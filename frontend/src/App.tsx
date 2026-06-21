import { useState, useEffect, useRef } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import './App.css';

interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

function App() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isConnected, setIsConnected] = useState<boolean | null>(null);
  const [model, setModel] = useState('google/gemini-2.5-flash');
  const [backendUrl, setBackendUrl] = useState('http://localhost:8000');
  
  // Settings Form States (temp states before saving)
  const [tempModel, setTempModel] = useState(model);
  const [tempBackendUrl, setTempBackendUrl] = useState(backendUrl);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  // Check backend status on load and poll every 10 seconds
  useEffect(() => {
    const checkStatus = async () => {
      try {
        const response = await fetch(`${backendUrl}/`);
        if (response.ok) {
          const data = await response.json();
          setIsConnected(true);
          // If the backend has a configured model, sync it
          if (data.default_model) {
            setModel(data.default_model);
            setTempModel(data.default_model);
          }
        } else {
          setIsConnected(false);
        }
      } catch (err) {
        setIsConnected(false);
      }
    };

    checkStatus();
    const interval = setInterval(checkStatus, 10000);
    return () => clearInterval(interval);
  }, [backendUrl]);

  // Auto-scroll to bottom of chat
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading]);

  // Adjust textarea height based on content
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  }, [input]);

  const handleSend = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMessageContent = input.trim();
    setInput('');
    setIsLoading(true);

    const userMessage: Message = { role: 'user', content: userMessageContent };
    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);

    // Add placeholder assistant message that we will stream into
    const assistantMessagePlaceholder: Message = { role: 'assistant', content: '' };
    setMessages((prev) => [...prev, assistantMessagePlaceholder]);

    try {
      const response = await fetch(`${backendUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: updatedMessages,
          model: model,
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to send message: ${response.statusText}`);
      }

      if (!response.body) {
        throw new Error('ReadableStream not supported.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        
        // Save the last partial line back to the buffer
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          
          const jsonStr = trimmed.substring(6);
          try {
            const data = JSON.parse(jsonStr);
            
            if (data.error) {
              setMessages((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  last.content = data.error;
                }
                return next;
              });
              break;
            }

            if (data.text) {
              setMessages((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  last.content += data.text;
                }
                return next;
              });
            }

            if (data.done) {
              // Completed streaming
            }
          } catch (err) {
            console.error('Error parsing SSE line:', trimmed, err);
          }
        }
      }
    } catch (err: any) {
      console.error('Fetch error:', err);
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'assistant') {
          last.content = `System Error: ${err.message || 'Could not communicate with the backend. Please check if your FastAPI server is running.'}`;
        }
        return next;
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleNewChat = () => {
    setMessages([]);
    setInput('');
  };

  const openSettings = () => {
    setTempModel(model);
    setTempBackendUrl(backendUrl);
    dialogRef.current?.showModal();
  };

  const saveSettings = (e: FormEvent) => {
    e.preventDefault();
    setModel(tempModel);
    setBackendUrl(tempBackendUrl);
    dialogRef.current?.close();
  };

  // Safe client-side markdown formatter
  const renderMessageContent = (text: string) => {
    if (!text) return <p className="loading-dots">Generating...</p>;

    // HTML escape utility
    const escapeHtml = (unsafe: string) => {
      return unsafe
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    };

    // Pre-parse code blocks to prevent formatting issues inside them
    const codeBlocks: string[] = [];
    let formattedText = text.replace(/```([\s\S]*?)```/g, (_, codeContent) => {
      const index = codeBlocks.length;
      codeBlocks.push(codeContent);
      return `__CODE_BLOCK_PLACEHOLDER_${index}__`;
    });

    // Escape HTML of the remaining text
    formattedText = escapeHtml(formattedText);

    // Format inline code: `code`
    formattedText = formattedText.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Format bold text: **bold**
    formattedText = formattedText.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Format titles: ### title
    formattedText = formattedText.replace(/^###\s+(.*)$/gm, '<h3>$1</h3>');

    // Format bullet lists
    const lines = formattedText.split('\n');
    let inList = false;
    const processedLines = lines.map((line) => {
      const listMatch = line.match(/^([-\*])\s+(.*)$/);
      if (listMatch) {
        let prefix = '';
        if (!inList) {
          inList = true;
          prefix = '<ul>';
        }
        return `${prefix}<li>${listMatch[2]}</li>`;
      } else {
        let prefix = '';
        if (inList) {
          inList = false;
          prefix = '</ul>';
        }
        return prefix + line;
      }
    });
    if (inList) {
      processedLines.push('</ul>');
    }
    formattedText = processedLines.join('\n');

    // Restore code blocks with proper escaping
    codeBlocks.forEach((codeContent, index) => {
      const escapedCode = escapeHtml(codeContent.trim());
      formattedText = formattedText.replace(
        `__CODE_BLOCK_PLACEHOLDER_${index}__`,
        `<pre><code class="block-code">${escapedCode}</code></pre>`
      );
    });

    // Split on double-newlines to make paragraphs, ignoring structural elements
    const paragraphs = formattedText.split(/\n{2,}/g);
    const htmlOutput = paragraphs
      .map((p) => {
        const trimmed = p.trim();
        if (!trimmed) return '';
        if (
          trimmed.startsWith('<pre>') ||
          trimmed.startsWith('<ul>') ||
          trimmed.startsWith('</ul>') ||
          trimmed.startsWith('<h3>')
        ) {
          return trimmed;
        }
        return `<p>${trimmed.replace(/\n/g, '<br />')}</p>`;
      })
      .join('');

    return <div dangerouslySetInnerHTML={{ __html: htmlOutput }} />;
  };

  return (
    <div className="app-container">
      {/* Sidebar - Desktop Only */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="logo-glow" />
          <h1 className="logo-text">Antigravity Chat</h1>
        </div>

        <div className="sidebar-content">
          <button type="button" className="sidebar-btn" onClick={handleNewChat}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            New Chat
          </button>

          <span className="sidebar-title">Settings & Tools</span>
          <button type="button" className="sidebar-btn" onClick={openSettings}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            System Config
          </button>
        </div>

        <div className="sidebar-footer">
          <div className="status-indicator">
            <span
              className={`dot ${
                isConnected === true
                  ? 'green'
                  : isConnected === false
                  ? 'yellow'
                  : 'yellow'
              }`}
            />
            {isConnected === true ? 'Server Online' : 'Connecting to Server...'}
          </div>
        </div>
      </aside>

      {/* Chat Area */}
      <main className="chat-area">
        {/* Chat Area Header */}
        <header className="chat-header">
          <div className="chat-header-info">
            <h2 className="chat-header-title">LLM Console</h2>
            <span className="chat-header-model">{model}</span>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              className="sidebar-btn"
              style={{
                display: 'none',
                padding: '0.4rem 0.8rem',
                fontSize: '0.85rem',
              }}
              id="mobile-settings-trigger"
              onClick={openSettings}
            >
              Config
            </button>
          </div>
        </header>

        {/* Messages List */}
        <div className="messages-container">
          {messages.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <h3 className="empty-title">FastAPI + OpenRouter LLM Console</h3>
              <p className="empty-subtitle">
                Enter your prompt below. The query will be sent to your FastAPI backend,
                which forwards it to OpenRouter and streams the tokens back dynamically.
              </p>
            </div>
          ) : (
            messages.map((msg, index) => (
              <div
                key={index}
                className={`chat-bubble ${msg.role === 'user' ? 'user' : 'assistant'}`}
              >
                <div className="avatar">
                  {msg.role === 'user' ? (
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                  ) : (
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 2a10 10 0 0 1 10 10c0 5.523-4.477 10-10 10S2 17.523 2 12c0-2.4 1.35-4.48 3-5.5V5a3 3 0 0 1 3-3h4z" />
                      <path d="M12 18v-4" />
                      <path d="M9 10h.01" />
                      <path d="M15 10h.01" />
                    </svg>
                  )}
                </div>
                <div className="message-content">
                  {msg.role === 'user' ? (
                    <p>{msg.content}</p>
                  ) : (
                    renderMessageContent(msg.content)
                  )}
                </div>
              </div>
            ))
          )}

          {isLoading && messages.length > 0 && messages[messages.length - 1].content === '' && (
            <div className="chat-bubble assistant">
              <div className="avatar">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 2a10 10 0 0 1 10 10c0 5.523-4.477 10-10 10S2 17.523 2 12c0-2.4 1.35-4.48 3-5.5V5a3 3 0 0 1 3-3h4z" />
                </svg>
              </div>
              <div className="loading-bubble">
                <span className="dot-pulse" />
                <span className="dot-pulse" />
                <span className="dot-pulse" />
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Bar */}
        <section className="input-panel">
          <form onSubmit={handleSend} className="input-container">
            <div className="input-row">
              <textarea
                ref={textareaRef}
                className="chat-input"
                placeholder="Type a message... (Shift+Enter for newline)"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                disabled={isLoading}
              />
              <button
                type="submit"
                className="send-btn"
                disabled={!input.trim() || isLoading}
                aria-label="Send prompt"
              >
                {isLoading ? (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ animation: 'spin 1s linear infinite' }}
                    aria-hidden="true"
                  >
                    <line x1="12" y1="2" x2="12" y2="6" />
                    <line x1="12" y1="18" x2="12" y2="22" />
                    <line x1="4.93" y1="4.93" x2="7.76" y2="7.76" />
                    <line x1="16.24" y1="16.24" x2="19.07" y2="19.07" />
                    <line x1="2" y1="12" x2="6" y2="12" />
                    <line x1="18" y1="12" x2="22" y2="12" />
                    <line x1="4.93" y1="19.07" x2="7.76" y2="16.24" />
                    <line x1="16.24" y1="7.76" x2="19.07" y2="4.93" />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                )}
              </button>
            </div>
          </form>
          <div className="input-footer-text">
            LLM Console utilizes FastAPI & OpenRouter. Model responses may contain inaccuracies.
          </div>
        </section>
      </main>

      {/* Config Dialog */}
      <dialog ref={dialogRef} className="settings-dialog">
        <form onSubmit={saveSettings}>
          <div className="settings-header">
            <h3 className="settings-title">System Settings</h3>
            <button
              type="button"
              className="close-dialog-btn"
              onClick={() => dialogRef.current?.close()}
            >
              &times;
            </button>
          </div>

          <div className="settings-field">
            <label className="settings-label" htmlFor="model-input">
              OpenRouter Model ID
            </label>
            <input
              id="model-input"
              type="text"
              className="settings-input"
              value={tempModel}
              onChange={(e) => setTempModel(e.target.value)}
              placeholder="e.g. google/gemini-2.5-flash"
              required
            />
          </div>

          <div className="settings-field">
            <label className="settings-label" htmlFor="backend-url-input">
              FastAPI Backend Endpoint
            </label>
            <input
              id="backend-url-input"
              type="text"
              className="settings-input"
              value={tempBackendUrl}
              onChange={(e) => setTempBackendUrl(e.target.value)}
              placeholder="http://localhost:8000"
              required
            />
          </div>

          <div className="settings-footer">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => dialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary">
              Save Config
            </button>
          </div>
        </form>
      </dialog>

      <style dangerouslySetInnerHTML={{__html: `
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        @media (max-width: 768px) {
          #mobile-settings-trigger {
            display: flex !important;
          }
        }
      `}} />
    </div>
  );
}

export default App;
