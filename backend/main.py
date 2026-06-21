import os
import json
import logging
from typing import List, Optional
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from openai import AsyncOpenAI
from dotenv import load_dotenv

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("chat-backend")

# Load environment variables
load_dotenv()

app = FastAPI(title="LLM Chat Backend", version="1.0.0")

# Configure CORS
# Allow requests from standard frontend development ports (Vite defaults to 5173 or 3000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # For simplicity, allow all. In production, restrict this.
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Pydantic models
class Message(BaseModel):
    role: str = Field(..., description="Role of the message author: 'user', 'assistant', or 'system'")
    content: str = Field(..., description="Content of the message")

class ChatRequest(BaseModel):
    messages: List[Message] = Field(..., description="Chronological list of chat messages")
    model: Optional[str] = Field(None, description="Override model to use on OpenRouter")

@app.get("/")
async def root():
    """Health check and configuration summary endpoint."""
    api_key_set = bool(os.getenv("OPENROUTER_API_KEY"))
    default_model = os.getenv("OPENROUTER_MODEL", "google/gemini-2.5-flash")
    return {
        "status": "healthy",
        "api_key_configured": api_key_set,
        "default_model": default_model,
        "message": "FastAPI chat backend is running."
    }

@app.post("/api/chat")
async def chat(request: ChatRequest):
    """
    Sends chat messages to OpenRouter and streams the response back using Server-Sent Events (SSE).
    """
    api_key = os.getenv("OPENROUTER_API_KEY")
    default_model = os.getenv("OPENROUTER_MODEL", "google/gemini-2.5-flash")
    model_to_use = request.model or default_model
    
    logger.info(f"Received chat request using model: {model_to_use}")

    # Fallback to help developer diagnose missing API Key
    if not api_key:
        logger.warning("OPENROUTER_API_KEY is not set.")
        async def key_missing_generator():
            error_msg = "Error: OPENROUTER_API_KEY is missing. Please set it in your backend/.env file and restart the backend server."
            yield f"data: {json.dumps({'error': error_msg})}\n\n"
        return StreamingResponse(key_missing_generator(), media_type="text/event-stream")

    # Initialize OpenAI client targeting OpenRouter
    # Standard headers for OpenRouter are optional but good practice to show app title
    client = AsyncOpenAI(
        base_url="https://openrouter.ai/api/v1",
        api_key=api_key,
        default_headers={
            "HTTP-Referer": "http://localhost:5173",
            "X-Title": "LLM Chat Client",
        }
    )

    async def sse_generator():
        try:
            # Transform pydantic model to dict for openai sdk
            formatted_messages = [{"role": msg.role, "content": msg.content} for msg in request.messages]
            
            response = await client.chat.completions.create(
                model=model_to_use,
                messages=formatted_messages,
                stream=True
            )
            
            async for chunk in response:
                if chunk.choices and len(chunk.choices) > 0:
                    delta = chunk.choices[0].delta
                    if delta.content:
                        yield f"data: {json.dumps({'text': delta.content})}\n\n"
                        
            # Signal the client that streaming is complete
            yield f"data: {json.dumps({'done': True})}\n\n"
            
        except Exception as e:
            logger.error(f"Error during streaming: {str(e)}")
            yield f"data: {json.dumps({'error': f'OpenRouter Error: {str(e)}'})}\n\n"

    return StreamingResponse(sse_generator(), media_type="text/event-stream")

if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", 8000))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
