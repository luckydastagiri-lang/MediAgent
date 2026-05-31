import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  Paperclip,
  Send,
  Volume2,
  PhoneCall,
  LogOut,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Trash2,
  Heart,
  Shield,
  PlusCircle,
  AlertTriangle,
  FileText,
  Globe,
  Mic,
  MicOff,
  User,
  ExternalLink,
  Search,
  XCircle
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  googleSignIn,
  initAuth,
  logout,
  logSignInToSheet
} from './auth';
import { GaplessPCMPlayer } from './pcm-util';
import { Message, Session, TriageResult } from './types';

export default function App() {
  // Authentication states
  const [user, setUser] = useState<any>(null);
  const [token, setToken] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [authChecking, setAuthChecking] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Clinic state elements
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [language, setLanguage] = useState<string>('Auto-Detect');

  // Input elements
  const [textVal, setTextVal] = useState('');
  const [stagedImage, setStagedImage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // AI Pipeline states
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamedResponseText, setStreamedResponseText] = useState('');

  // S2S Voice Intercom states
  const [isVoiceCallActive, setIsVoiceCallActive] = useState(false);
  const [voiceCallStatus, setVoiceCallStatus] = useState('');
  const wsRef = useRef<WebSocket | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const voicePlayerRef = useRef<GaplessPCMPlayer | null>(null);

  // Standard TTS State
  const [playingTtsId, setPlayingTtsId] = useState<string | null>(null);
  const ttsPlayerRef = useRef<GaplessPCMPlayer | null>(null);

  // Standard display feedback
  const [authError, setAuthError] = useState<string>('');
  const bottomRef = useRef<HTMLDivElement>(null);

  // Initialize listener
  useEffect(() => {
    const unsubscribe = initAuth(
      (currentUser, accessToken) => {
        setUser(currentUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setAuthChecking(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setAuthChecking(false);
      }
    );
    return () => unsubscribe();
  }, []);

  // Fetch SQLite session indexes
  const fetchSessions = async () => {
    try {
      const response = await fetch('/api/sessions');
      if (response.ok) {
        const list = await response.json();
        setSessions(list);
      }
    } catch (err) {
      console.error('Failed to query sessions:', err);
    }
  };

  useEffect(() => {
    if (user) {
      fetchSessions();
    }
  }, [user]);

  // Load message sequences from SQLite database
  const loadSessionMessages = async (sid: string) => {
    try {
      const response = await fetch(`/api/sessions/${sid}/messages`);
      if (response.ok) {
        const msgs = await response.json();
        setMessages(msgs);
        setActiveSessionId(sid);
      }
    } catch (err) {
      console.error('Failed to load messages:', err);
    }
  };

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, streamedResponseText, isStreaming]);

  // Trigger Google Sign-in
  const handleGoogleSignIn = async () => {
    setIsLoggingIn(true);
    setAuthError('');
    try {
      const res = await googleSignIn();
      if (res) {
        setUser(res.user);
        setToken(res.accessToken);
        setNeedsAuth(false);
      }
    } catch (err: any) {
      setAuthError(err?.message || 'Login sequence failed. Please re-try.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    setToken(null);
    setNeedsAuth(true);
    setActiveSessionId(null);
    setMessages([]);
  };

  // Begin a fresh timeline
  const handleBeginNewSession = async () => {
    const initialTitle = prompt('Please describe symptoms briefly to label this session:', 'New Diagnosis Task');
    if (!initialTitle?.trim()) return;

    const newId = `session_${Date.now()}`;
    try {
      const response = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: newId, title: initialTitle.trim() })
      });

      if (response.ok) {
        await fetchSessions();
        await loadSessionMessages(newId);
      }
    } catch (err) {
      console.error('Creating session crashed:', err);
    }
  };

  const handleDeleteSession = async (sid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm('Erase this clinical history entry completely?')) return;

    try {
      const res = await fetch(`/api/sessions/${sid}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        await fetchSessions();
        if (activeSessionId === sid) {
          setActiveSessionId(null);
          setMessages([]);
        }
      }
    } catch (err) {
      console.error('Removing session failed:', err);
    }
  };

  // Handle uploaded medical images
  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onloadend = () => {
      setStagedImage(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  // Dispatch message and initialize Agent parallel streams
  const handleSendMessage = async (customText?: string) => {
    const finalVal = customText || textVal;
    if (!finalVal.trim() && !stagedImage) return;

    let currentSessionId = activeSessionId;
    const finalStagedImage = stagedImage;

    // Reset fields instantly for responsive feedback
    if (!customText) setTextVal('');
    setStagedImage(null);

    if (!currentSessionId) {
      // Auto-create a session named with the patient's symptoms
      let initialTitle = 'Assessment';
      if (finalVal.trim()) {
        const words = finalVal.trim().split(/\s+/);
        initialTitle = words.slice(0, 5).join(' ') + (words.length > 5 ? '...' : '');
      } else if (finalStagedImage) {
        initialTitle = 'Visual Symptom Analysis';
      }

      currentSessionId = `session_${Date.now()}`;
      try {
        const response = await fetch('/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: currentSessionId, title: initialTitle })
        });

        if (response.ok) {
          await fetchSessions();
          setActiveSessionId(currentSessionId);
        } else {
          alert('Could not start a clinical session. Please try again.');
          return;
        }
      } catch (err) {
        console.error('Failed to auto-create session:', err);
        return;
      }
    }

    const patientMsgId = `msg_${Date.now()}_user`;

    const userMessage: Message = {
      id: patientMsgId,
      sessionId: currentSessionId,
      role: 'user',
      content: finalVal,
      createdAt: new Date().toISOString(),
      imageUrl: finalStagedImage || undefined,
      modalityUsed: finalStagedImage ? 'image' : 'text'
    };

    // Push into active UI feed
    const updatedMessages = [...(activeSessionId === currentSessionId ? messages : []), userMessage];
    setMessages(updatedMessages);

    // Persist patient statement immediately to database
    try {
      await fetch(`/api/sessions/${currentSessionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userMessage)
      });
    } catch (e) {
      console.error('Database write error for user message:', e);
    }

    // Initialize Parallel Agents
    setIsStreaming(true);
    setStreamedResponseText('');

    let accumulatedConversationalReply = '';
    const assistantMsgId = `msg_${Date.now()}_agent`;

    // PIPELINE 1: Streaming Bedside Manner Conversational Agent (Agent 1)
    try {
      const response = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: updatedMessages,
          language,
          lastMessageImage: finalStagedImage
        })
      });

      if (!response.ok) {
        throw new Error('Streaming reassurance API returned error status.');
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder('utf-8');

      if (reader) {
        let chunkRemainder = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const textChunk = decoder.decode(value, { stream: true });
          const rows = (chunkRemainder + textChunk).split('\n\n');
          chunkRemainder = rows.pop() || '';

          for (const row of rows) {
            if (row.trim().startsWith('data: ')) {
              const cleaned = row.replace('data: ', '').trim();
              if (cleaned === '[DONE]') break;
              try {
                const parsed = JSON.parse(cleaned);
                if (parsed.text) {
                  accumulatedConversationalReply += parsed.text;
                  setStreamedResponseText(accumulatedConversationalReply);
                }
              } catch (e) {
                // Ignore parsing fragment errors safely
              }
            }
          }
        }
      }
    } catch (err: any) {
      console.error('Streaming Agent 1 crashed:', err);
      accumulatedConversationalReply = `I am securely compiling clinical analytics for your described concerns...`;
      setStreamedResponseText(accumulatedConversationalReply);
    } finally {
      setIsStreaming(false);
    }

    // PIPELINE 2: Background Precise JSON Analyzer (Agent 2)
    setIsAnalyzing(true);
    try {
      const resp = await fetch('/api/chat/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: updatedMessages,
          lastMessageImage: finalStagedImage
        })
      });

      if (!resp.ok) {
        throw new Error('Analysis API error');
      }

      const triageResult: TriageResult = await resp.json();

      // Create final assistant message with conversational text and structured card results
      const assistantMessage: Message = {
        id: assistantMsgId,
        sessionId: currentSessionId,
        role: 'assistant',
        content: accumulatedConversationalReply || 'Detailed clinical prescreen analyzer dashboard loaded below:',
        createdAt: new Date().toISOString(),
        triageData: triageResult
      };

      // Push final package to UI and clear streams
      setMessages((prev) => [...prev, assistantMessage]);
      setStreamedResponseText('');

      // Persist clinical triage result payload to SQLite
      await fetch(`/api/sessions/${currentSessionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assistantMessage)
      });

      // Reload timeline sidebar to paint updated severity colors
      fetchSessions();
    } catch (err) {
      console.error('Clinical analysis Agent 2 crashed:', err);
      // Fallback message save anyway
      const fallbackMsg: Message = {
        id: assistantMsgId,
        sessionId: currentSessionId,
        role: 'assistant',
        content: accumulatedConversationalReply,
        createdAt: new Date().toISOString()
      };
      setMessages((prev) => [...prev, fallbackMsg]);
      setStreamedResponseText('');

      await fetch(`/api/sessions/${currentSessionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fallbackMsg)
      });
    } finally {
      setIsAnalyzing(false);
    }
  };

  // Convert text output to Supportive Speech out loud using standard PCM Playback
  const handlePlayTts = async (msgId: string, contentText: string, triageSummary?: string) => {
    if (playingTtsId === msgId) {
      setPlayingTtsId(null);
      return;
    }

    setPlayingTtsId(msgId);
    let fullSpokenSpeech = contentText;
    if (triageSummary) {
      fullSpokenSpeech = `${contentText}. Triage evaluation summary: ${triageSummary}`;
    }

    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: fullSpokenSpeech })
      });

      if (response.ok) {
        const { base64Audio } = await response.json();
        if (base64Audio) {
          if (!ttsPlayerRef.current) {
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            ttsPlayerRef.current = new GaplessPCMPlayer(ctx, 24000);
          }
          ttsPlayerRef.current.clearQueue();
          ttsPlayerRef.current.playChunk(base64Audio);
        }
      }
    } catch (err) {
      console.error('Speech synthesis failure:', err);
    } finally {
      setPlayingTtsId(null);
    }
  };

  /**
   * Start Low-Latency S2S voice intercom
   */
  const handleStartVoiceCall = async () => {
    try {
      setIsVoiceCallActive(true);
      setVoiceCallStatus('Requesting intercom channel...');

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/live`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      micCtxRef.current = audioCtx;
      voicePlayerRef.current = new GaplessPCMPlayer(audioCtx, 16000);

      ws.onopen = async () => {
        setVoiceCallStatus('Voice Intercom Connected. Talk supportively...');
        
        // Grab microphone audio downsampled directly to 16000Hz by AudioContext
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micStreamRef.current = micStream;

        const source = audioCtx.createMediaStreamSource(micStream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        micProcessorRef.current = processor;

        source.connect(processor);
        processor.connect(audioCtx.destination);

        processor.onaudioprocess = (e) => {
          const rawSamples = e.inputBuffer.getChannelData(0);
          // Scale raw Float32 microphone data sequentially to base64 S16 PCM
          const resultPCMArray = new Int16Array(rawSamples.length);
          for (let i = 0; i < rawSamples.length; i++) {
            resultPCMArray[i] = Math.max(-1, Math.min(1, rawSamples[i])) * 32767;
          }
          const base64 = btoa(String.fromCharCode(...new Uint8Array(resultPCMArray.buffer)));
          
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ audio: base64 }));
          }
        };
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'audio' && msg.audio && voicePlayerRef.current) {
            voicePlayerRef.current.playChunk(msg.audio);
          } else if (msg.type === 'interrupted') {
            voicePlayerRef.current?.clearQueue();
          }
        } catch (e) {
          console.error('WS stream read error:', e);
        }
      };

      ws.onclose = () => {
        handleStopVoiceCall();
      };
    } catch (err: any) {
      console.error('Voice call error:', err);
      setIsVoiceCallActive(false);
      alert('Intercom launch crashed. Check microphone permissions and retry: ' + err.message);
    }
  };

  const handleStopVoiceCall = () => {
    setIsVoiceCallActive(false);
    setVoiceCallStatus('');
    try {
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (micProcessorRef.current) {
        micProcessorRef.current.disconnect();
      }
      if (micCtxRef.current) {
        micCtxRef.current.close().catch(() => {});
      }
      if (wsRef.current) {
        wsRef.current.close();
      }
    } catch (e) {
      console.error('Audio teardown error:', e);
    }
  };

  // Color helpers for triage outcome cards
  const getSeverityStyles = (risk: string) => {
    switch (risk) {
      case 'High':
        return {
          banner: 'bg-rose-950/45 border-rose-800/40 text-rose-200',
          badge: 'bg-rose-600 text-white shadow-rose-950',
          text: 'text-rose-200 border-rose-800/50',
          bullet: 'text-rose-400',
          sideDot: 'bg-rose-500'
        };
      case 'Medium':
        return {
          banner: 'bg-amber-950/45 border-amber-800/45 text-amber-200',
          badge: 'bg-amber-500 text-white shadow-amber-950',
          text: 'text-amber-200 border-amber-800/50',
          bullet: 'text-amber-400',
          sideDot: 'bg-amber-500'
        };
      default:
        return {
          banner: 'bg-emerald-950/45 border-emerald-800/45 text-emerald-200',
          badge: 'bg-emerald-600 text-white shadow-emerald-950',
          text: 'text-emerald-200 border-emerald-800/50',
          bullet: 'text-emerald-400',
          sideDot: 'bg-emerald-500'
        };
    }
  };

  // Loading Splash State
  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#0A0B0D] flex flex-col items-center justify-center p-4 selection:bg-blue-900/40">
        <div className="text-center space-y-4">
          <div className="w-14 h-14 bg-blue-600 rounded-2xl flex items-center justify-center text-white font-bold shadow-lg animate-pulse mx-auto">
            <Activity className="w-8 h-8 animate-spin" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[#E1E4E8]">MediAgent Workspace</h1>
            <p className="text-blue-500 font-semibold text-[10px] tracking-widest uppercase mt-1 animate-pulse">Initializing Secure Portal...</p>
          </div>
        </div>
      </div>
    );
  }

  // Onboarding Login Portal
  if (needsAuth) {
    return (
      <div className="min-h-screen bg-[#0A0B0D] flex flex-col items-center justify-center p-4 selection:bg-blue-900/40">
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="w-full max-w-md bg-[#060708] rounded-3xl p-8 border border-[#1F2228] shadow-2xl"
        >
          {/* Logo Heading */}
          <div className="flex flex-col items-center text-center space-y-3 mb-8">
            <div className="w-14 h-14 bg-blue-600 rounded-2xl flex items-center justify-center text-white font-bold shadow-lg shadow-blue-950/30">
              <Activity className="w-8 h-8" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#E1E4E8]">MediAgent</h1>
              <p className="text-blue-500 font-semibold text-xs tracking-widest uppercase mt-1">Telemedicine Prescreener</p>
            </div>
          </div>

          {/* Display general Errors */}
          {authError && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="mb-4 p-3 bg-rose-950/40 border border-rose-800/40 rounded-xl flex items-start space-x-2 text-rose-300 text-xs"
            >
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{authError}</span>
            </motion.div>
          )}

          {/* GSI Authenticator Core Button */}
          <button
            onClick={handleGoogleSignIn}
            disabled={isLoggingIn}
            className="w-full flex items-center justify-center p-3 border border-[#2D3139] bg-[#1A1D23] hover:bg-[#252A33] rounded-2xl cursor-pointer text-[#E1E4E8] font-medium text-sm transition-all shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 relative overflow-hidden"
          >
            {isLoggingIn ? (
              <div className="flex items-center space-x-2">
                <Loader2 className="w-4 h-4 animate-spin text-slate-500" />
                <span>Verifying credentials...</span>
              </div>
            ) : (
              <div className="flex items-center justify-between w-full px-4">
                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-5 h-5 shrink-0">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                </svg>
                <span className="flex-1 text-center font-semibold text-[#E1E4E8] text-sm">Sign in with Google</span>
              </div>
            )}
          </button>

          <div className="mt-8 flex items-center justify-center space-x-6 text-[11px] text-[#535C68] font-medium">
            <div className="flex items-center space-x-1">
              <Shield className="w-3.5 h-3.5 text-blue-500" />
              <span>Symmetric Encryptions</span>
            </div>
            <div className="flex items-center space-x-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-blue-500" />
              <span>Full-Stack Triage</span>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  // Active Authenticated Clinic Workspace Layout
  return (
    <div className="min-h-screen bg-[#0A0B0D] flex flex-col font-sans selection:bg-blue-900/40 select-none text-[#E1E4E8]">
      
      {/* Top Header dashboard */}
      <header className="bg-[#0A0B0D]/80 backdrop-blur-md border-b border-[#1F2228] px-6 py-4 flex items-center justify-between sticky top-0 z-40 shadow-xl">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white font-bold shadow-md shadow-blue-950/20">
            <Activity className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#E1E4E8] tracking-tight flex items-center gap-2">
              MediAgent <span className="text-xs bg-blue-950/50 text-blue-400 border border-blue-800/40 font-semibold px-2 py-0.5 rounded-full">Interactive Prescreener</span>
            </h1>
            <p className="text-[11px] text-[#8B949E] font-medium">Parallel AI Triage Pipeline</p>
          </div>
        </div>

        {/* Profile information section */}
        <div className="flex items-center space-x-4">
          
          {/* Multilingual Selector */}
          <div className="flex items-center space-x-1.5 bg-[#15181E] px-3 py-1.5 rounded-xl border border-[#2D3139]">
            <Globe className="w-4 h-4 text-[#8B949E]" />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="text-xs bg-transparent outline-none border-none text-[#E1E4E8] font-medium cursor-pointer"
            >
              <option value="Auto-Detect" className="bg-[#15181E] text-[#E1E4E8]">🌍 Auto-Detect (All Languages)</option>
              <option value="English" className="bg-[#15181E] text-[#E1E4E8]">English</option>
              <option value="Español" className="bg-[#15181E] text-[#E1E4E8]">Español</option>
              <option value="العربية" className="bg-[#15181E] text-[#E1E4E8]">العربية</option>
              <option value="हिन्दी" className="bg-[#15181E] text-[#E1E4E8]">हिन्दी (Hindi)</option>
              <option value="తెలుగు" className="bg-[#15181E] text-[#E1E4E8]">తెలుగు (Telugu)</option>
              <option value="ಕನ್ನಡ" className="bg-[#15181E] text-[#E1E4E8]">ಕನ್ನಡ (Kannada)</option>
              <option value="Français" className="bg-[#15181E] text-[#E1E4E8]">Français</option>
              <option value="Deutsch" className="bg-[#15181E] text-[#E1E4E8]">Deutsch</option>
              <option value="日本語" className="bg-[#15181E] text-[#E1E4E8]">日本語 (Japanese)</option>
            </select>
          </div>

          {/* User badge details */}
          {user && (
            <div className="flex items-center space-x-3 bg-[#15181E] p-1.5 rounded-full border border-[#2D3139] leading-none">
              <div className="w-8 h-8 rounded-full bg-[#1A1D23] overflow-hidden shrink-0 border border-blue-500/30">
                {user.photoURL ? (
                  <img src={user.photoURL} alt="p" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                ) : (
                  <div className="w-full h-full text-xs font-bold text-[#E1E4E8] flex items-center justify-center">
                    {user.displayName?.charAt(0) || 'U'}
                  </div>
                )}
              </div>
              <div className="pr-2 hidden sm:block text-left">
                <p className="text-xs font-semibold text-[#E1E4E8]">{user.displayName || 'Doctor User'}</p>
                <p className="text-[10px] text-[#8B949E] mt-0.5 truncate max-w-[120px]">{user.email}</p>
              </div>
              <button
                onClick={handleLogout}
                className="p-1.5 text-[#8B949E] hover:text-[#E1E4E8] hover:bg-rose-950/40 rounded-full cursor-pointer transition-all shrink-0"
                title="Disconnect Workspace"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Split Grid Section */}
      <div className="flex-1 grid grid-cols-12 overflow-hidden h-[calc(100vh-73px)] bg-[#0A0B0D]">
        
        {/* Sidebar Left Column: Sessions history (col-3) */}
        <aside className="col-span-12 md:col-span-3 bg-[#060708] text-[#E1E4E8] flex flex-col border-r border-[#1F2228]">
          
          <div className="p-4 border-b border-[#1F2228] flex items-center justify-between shrink-0">
            <div>
              <p className="text-[10px] text-[#535C68] font-semibold uppercase tracking-widest leading-none mb-1">Clinic Records</p>
              <h2 className="text-sm font-bold text-[#E1E4E8]">Prescreening Timeline</h2>
            </div>
            <button
              onClick={handleBeginNewSession}
              className="p-2 bg-gradient-to-tr from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 rounded-xl text-white cursor-pointer shadow-md shadow-blue-950/40 font-medium text-xs flex items-center gap-1.5 transition-all text-center"
              title="New consultation"
            >
              <PlusCircle className="w-4 h-4" />
              <span className="hidden lg:inline text-xs font-bold">New Task</span>
            </button>
          </div>

          {/* Search timeline bar */}
          <div className="px-4 py-2 border-b border-[#1F2228] bg-[#0A0B0D]/30 shrink-0">
            <div className="relative flex items-center">
              <Search className="w-4 h-4 text-[#535C68] absolute left-3 pointer-events-none" />
              <input
                type="text"
                placeholder="Search cases & symptoms..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-[#15181E] rounded-xl pl-9 pr-8 py-2 text-xs border border-[#2D3139] text-[#E1E4E8] placeholder:text-[#535C68] outline-none focus:ring-1 focus:ring-blue-500/50 focus:border-blue-500 transition-all font-sans"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 text-[#535C68] hover:text-[#E1E4E8] text-[10px] font-bold transition-all px-1 py-0.5 rounded bg-[#1A1D23]"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Historical timeline logs */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {(() => {
              const filteredSessions = sessions.filter((sess) =>
                sess.title.toLowerCase().includes(searchQuery.toLowerCase())
              );

              if (filteredSessions.length === 0) {
                return (
                  <div className="text-center py-10 space-y-3 animate-fade-in">
                    <FileText className="w-10 h-10 text-[#535C68] mx-auto" />
                    <p className="text-xs text-[#8B949E] max-w-[180px] mx-auto leading-relaxed">
                      {searchQuery
                        ? `No cases match "${searchQuery}"`
                        : "No diagnosis logs available. Click '+ New Task' above to start clinical analysis."}
                    </p>
                  </div>
                );
              }

              return filteredSessions.map((sess) => {
                const isActive = sess.id === activeSessionId;
                const risk = sess.riskLevel;
                let dotClr = 'bg-[#535C68]';
                if (risk === 'High') dotClr = 'bg-rose-500';
                else if (risk === 'Medium') dotClr = 'bg-amber-400';
                else if (risk === 'Low') dotClr = 'bg-emerald-400';

                return (
                  <div
                    key={sess.id}
                    onClick={() => loadSessionMessages(sess.id)}
                    className={`p-3 rounded-2xl border cursor-pointer select-none transition-all relative overflow-hidden group flex items-start gap-3 ${
                      isActive
                        ? 'bg-[#15181E] border-[#2D3139] text-white shadow-lg animate-fade-in'
                        : 'bg-transparent border-transparent hover:bg-[#15181E]/50 text-[#8B949E] hover:text-[#E1E4E8]'
                    }`}
                  >
                    <div className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${dotClr}`} />
                    <div className="flex-1 text-left min-w-0">
                      <p className="text-xs font-bold truncate pr-3">{sess.title}</p>
                      <p className="text-[10px] text-[#535C68] mt-1 font-mono">
                        {new Date(sess.lastActive).toLocaleDateString()} at {new Date(sess.lastActive).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    {/* Trash Delete past session */}
                    <button
                      onClick={(e) => handleDeleteSession(sess.id, e)}
                      className="opacity-0 group-hover:opacity-100 p-1 text-[#535C68] hover:text-rose-400 rounded transition-all absolute right-2 top-2.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              });
            })()}
          </div>

          <div className="p-4 border-t border-[#1F2228] bg-[#060708] text-[9px] text-[#535C68] tracking-wider uppercase font-mono flex items-center justify-between">
            <span>mediagent.db local sync</span>
            <span className="text-emerald-400 font-bold">online</span>
          </div>
        </aside>

        {/* Sidebar Right Interaction Dashboard */}
        <main className="col-span-12 md:col-span-9 flex flex-col bg-[#0A0B0D] relative overflow-hidden text-[#E1E4E8]">
          <div className="flex-grow flex flex-col overflow-hidden h-full">
            
            {/* Unified Header Info Bar */}
            <div className="bg-[#0A0B0D] border-b border-[#1F2228] px-6 py-3 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2">
                <span className={`w-2.5 h-2.5 rounded-full ${activeSessionId ? 'bg-emerald-400' : 'bg-blue-500'} animate-pulse`} />
                <div>
                  <p className="text-[10px] text-[#535C68] font-bold uppercase tracking-wider leading-none">
                    {activeSessionId ? 'Diagnostic Task ID' : 'MediAgent Clinical Portal'}
                  </p>
                  <p className="text-xs font-bold text-[#E1E4E8] truncate max-w-[200px] sm:max-w-[340px] mt-0.5">
                    {activeSessionId 
                      ? (sessions.find((s) => s.id === activeSessionId)?.title || 'Selected Intake Session')
                      : 'Interactive ChatGPT-style Medical Triager'
                    }
                  </p>
                </div>
              </div>
              
              {/* Live speech feedback notification */}
              {isVoiceCallActive && (
                <span className="flex items-center space-x-1.5 bg-emerald-950/40 border border-emerald-800/50 text-emerald-400 font-bold text-xs px-3 py-1 rounded-full animate-bounce">
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Intercom Active</span>
                </span>
              )}
            </div>

            {/* Scrollable Core Interaction Window */}
            <div className="flex-grow overflow-y-auto px-6 py-6 space-y-6 bg-[#0A0B0D]">
              {!activeSessionId ? (
                /* CHATGPT-STYLE HOMEPAGE WELCOME CONTAINER */
                <div className="h-full flex flex-col items-center justify-center p-4 text-center max-w-2xl mx-auto space-y-8 my-auto min-h-[420px]">
                  <motion.div
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    className="flex flex-col items-center"
                  >
                    <div className="w-16 h-16 bg-blue-950/30 text-blue-400 rounded-2xl flex items-center justify-center mb-6 border border-blue-900/20 shadow-md">
                      <Heart className="w-9 h-9 animate-pulse text-blue-500" />
                    </div>
                    <h2 className="text-2xl font-black text-[#E1E4E8] tracking-tight sm:text-3xl">
                      How can MediAgent help you today?
                    </h2>
                    <p className="text-xs sm:text-sm text-[#8B949E] leading-relaxed mt-3 max-w-lg">
                      MediAgent combines parallel AI models for empathetic medical conversations and clinical analysis. Type your concerns below or choose an assessment starter to launch your secure diagnostics instantly.
                    </p>
                  </motion.div>

                  {/* Starter Quick Actions Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full text-left">
                    <div 
                      onClick={() => handleSendMessage('I have sudden intense migraine, blurry vision, and light sensitivity.')}
                      className="p-4 bg-[#15181E] hover:bg-[#1E222B] rounded-2xl border border-[#2D3139] hover:border-blue-500/40 cursor-pointer transition-all group shadow-sm active:scale-[0.98]"
                    >
                      <p className="text-xs font-bold text-blue-300 group-hover:text-blue-400 transition-colors">⚡ Acute Head Pressure & Vision</p>
                      <p className="text-[11px] text-[#8B949E] mt-1.5 leading-normal">
                        "I have a sudden sharp headache behind my left eye and trouble focusing in bright screens..."
                      </p>
                    </div>
                    <div 
                      onClick={() => handleSendMessage('My child woke up with a dry wheezing cough and low fever.')}
                      className="p-4 bg-[#15181E] hover:bg-[#1E222B] rounded-2xl border border-[#2D3139] hover:border-blue-500/40 cursor-pointer transition-all group shadow-sm active:scale-[0.98]"
                    >
                      <p className="text-xs font-bold text-emerald-300 group-hover:text-emerald-400 transition-colors">👶 Pediatric Wheeze & Cough</p>
                      <p className="text-[11px] text-[#8B949E] mt-1.5 leading-normal">
                        "My toddler woke up crying with a raspy sound, low-grade temperature, and sinus congestion..."
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2 text-[10px] text-[#535C68] font-mono uppercase bg-[#15181E]/30 border border-[#2D3139] px-4 py-1.5 rounded-full">
                    <Shield className="w-3.5 h-3.5 text-blue-500" />
                    <span>Relational SQLite Engine</span>
                    <span className="text-[#3A3F47]">•</span>
                    <span>Empathetic Clinical Reassurance</span>
                  </div>
                </div>
              ) : (
                /* CONVERSATION TIMELINE VIEW */
                <div className="space-y-6">
                  {messages.length === 0 && !isStreaming && (
                    <div className="text-center py-12 space-y-4">
                      <div className="w-16 h-16 bg-[#15181E] rounded-full flex items-center justify-center mx-auto text-[#535C68] border border-[#2D3139]">
                        <FileText className="w-8 h-8" />
                      </div>
                      <p className="text-sm font-bold text-[#E1E4E8]">Intake dialogue is blank.</p>
                      <p className="text-xs text-[#8B949E] max-w-sm mx-auto leading-relaxed">
                        Input symptom text descriptors, upload past medication prescriptions or visible cutaneous rashes, or connect the Live Voice Intercom channel below.
                      </p>
                    </div>
                  )}

                  {messages.map((m) => {
                    const isUser = m.role === 'user';
                    return (
                      <div
                        key={m.id}
                        className={`flex ${isUser ? 'justify-end' : 'justify-start'} w-full`}
                      >
                        <div
                          className={`max-w-[90%] md:max-w-[75%] rounded-3xl px-5 py-4 text-left shadow-lg ${
                            isUser
                              ? 'bg-[#1A1D23] text-[#E1E4E8] border border-[#2D3139] rounded-tr-none'
                              : 'bg-[#15181E] text-[#E1E4E8] border border-[#2D3139] rounded-tl-none'
                          }`}
                        >
                          {/* Modality feedback badge inside dialogue bubble */}
                          {!isUser && (
                            <div className="flex items-center justify-between mb-2 pb-1.5 border-b border-[#2D3139]">
                              <span className="text-[10px] bg-blue-950/50 text-blue-400 border border-blue-900/30 font-semibold px-2 py-0.5 rounded-md uppercase tracking-wider">
                                System Reassurance Outpost
                              </span>
                              
                              {/* Audio Output play interface */}
                              <button
                                onClick={() => handlePlayTts(m.id, m.content, m.triageData?.summary)}
                                disabled={playingTtsId !== null && playingTtsId !== m.id}
                                className={`p-1.5 rounded-lg border flex items-center space-x-1 font-bold text-[10px] cursor-pointer hover:bg-[#252A33] transition-all ${
                                  playingTtsId === m.id
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-[#1A1D23] text-[#E1E4E8] border-[#2D3139]'
                                }`}
                                title="Hear triaging synthesized read aloud"
                              >
                                {playingTtsId === m.id ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>Synthesizing...</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3.5 h-3.5 text-blue-400 animate-pulse" />
                                    <span>Speech Playback</span>
                                  </>
                                )}
                              </button>
                            </div>
                          )}

                          {/* Image attachments if supplied */}
                          {m.imageUrl && (
                            <div className="rounded-xl overflow-hidden mb-3 max-w-sm border border-[#2D3139]">
                              <img src={m.imageUrl} alt="Intake Visual" className="w-full object-cover max-h-[220px]" referrerPolicy="no-referrer" />
                            </div>
                          )}

                          <p className="text-sm font-medium leading-relaxed whitespace-pre-wrap text-[#D1D5DB]">{m.content}</p>

                          {/* INJECTED PARALLEL CLIENT TRIAGE RESULT CARDS */}
                          {m.triageData && (
                            <motion.div
                              initial={{ opacity: 0, y: 15 }}
                              animate={{ opacity: 1, y: 0 }}
                              className="mt-4 pt-4 border-t border-[#2D3139] text-[#E1E4E8] font-sans space-y-4"
                            >
                              {/* Risk Header alert */}
                              {(() => {
                                const styles = getSeverityStyles(m.triageData.riskLevel);
                                return (
                                  <div className={`p-3.5 rounded-2xl border flex items-center justify-between shadow-[0_4px_20px_rgba(0,0,0,0.25)] ${styles.banner}`}>
                                    <div className="flex items-center space-x-2.5">
                                      <span className={`w-3.5 h-3.5 rounded-full animate-ping shrink-0 ${styles.sideDot}`} />
                                      <div>
                                        <p className="text-[9px] font-bold uppercase tracking-widest leading-none text-[#8B949E]">Diagnostic Severity</p>
                                        <p className="text-xs font-black uppercase mt-1">
                                          Triage Level: {m.triageData.riskLevel} Case
                                        </p>
                                      </div>
                                    </div>
                                    <span className={`text-[10px] font-bold px-3 py-1 rounded-xl uppercase shrink-0 shadow-sm ${styles.badge}`}>
                                      {m.triageData.riskLevel}
                                    </span>
                                  </div>
                                );
                              })()}

                              {/* Summary detail */}
                              <div className="bg-[#1A1D23] border border-[#2D3139] p-3 rounded-2xl">
                                <p className="text-[10px] text-[#535C68] font-bold uppercase leading-none mb-1.5">Clinical Analysis Summary</p>
                                <p className="text-xs text-[#8B949E] font-medium leading-relaxed">{m.triageData.summary}</p>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                
                                {/* Symptoms checklist */}
                                <div className="bg-[#1A1D23] border border-[#2D3139] p-3 rounded-2xl shadow-sm">
                                  <p className="text-[10px] text-blue-400 font-bold uppercase leading-none mb-2">Symptoms Isolated</p>
                                  <ul className="space-y-1.5 font-sans">
                                    {m.triageData.symptoms.map((sym, idx) => (
                                      <li key={idx} className="text-[#8B949E] text-xs flex items-start gap-1.5 leading-normal">
                                        <span className="text-blue-500 shrink-0 font-bold">•</span>
                                        <span>{sym}</span>
                                      </li>
                                    ))}
                                    {m.triageData.symptoms.length === 0 && (
                                      <li className="text-xs text-[#535C68]">None detected.</li>
                                    )}
                                  </ul>
                                </div>

                                {/* Active suggested ingredients prescriptions */}
                                <div className="bg-[#1A1D23] border border-[#2D3139] p-3 rounded-2xl shadow-sm">
                                  <p className="text-[10px] text-emerald-400 font-bold uppercase leading-none mb-2">Draft Recovery Active Ingredients</p>
                                  <ul className="space-y-1.5 font-sans">
                                    {m.triageData.medications.map((med, idx) => (
                                      <li key={idx} className="text-[#8B949E] text-xs flex items-start gap-1.5 leading-normal">
                                        <span className="text-emerald-500 shrink-0 font-bold">💊</span>
                                        <span>{med}</span>
                                      </li>
                                    ))}
                                    {m.triageData.medications.length === 0 && (
                                      <li className="text-xs text-[#535C68]">Not indicated.</li>
                                    )}
                                  </ul>
                                </div>

                              </div>

                              {/* Dietary & Lifestyle Restrictions */}
                              {((m.triageData.avoidFoods && m.triageData.avoidFoods.length > 0) || 
                               (m.triageData.avoidActivities && m.triageData.avoidActivities.length > 0)) && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  {/* Foods & Drinks to Avoid */}
                                  <div className="bg-[#1A1D23] border border-amber-950/40 p-3 rounded-2xl shadow-sm">
                                    <p className="text-[10px] text-amber-500 font-bold uppercase leading-none mb-2 flex items-center gap-1.5">
                                      <XCircle className="w-3.5 h-3.5 text-amber-500" />
                                      Diet & Foods to Avoid
                                    </p>
                                    <ul className="space-y-1.5 font-sans">
                                      {m.triageData.avoidFoods && m.triageData.avoidFoods.map((food, idx) => (
                                        <li key={idx} className="text-[#8B949E] text-xs flex items-start gap-1.5 leading-normal">
                                          <span className="text-amber-500/80 shrink-0 font-bold">•</span>
                                          <span>{food}</span>
                                        </li>
                                      ))}
                                      {(!m.triageData.avoidFoods || m.triageData.avoidFoods.length === 0) && (
                                        <li className="text-xs text-[#535C68]">No specific dietary hazards specified.</li>
                                      )}
                                    </ul>
                                  </div>

                                  {/* Habits & Activities to Avoid */}
                                  <div className="bg-[#1A1D23] border border-orange-950/40 p-3 rounded-2xl shadow-sm">
                                    <p className="text-[10px] text-orange-400 font-bold uppercase leading-none mb-2 flex items-center gap-1.5">
                                      <XCircle className="w-3.5 h-3.5 text-orange-400" />
                                      Activities & Habits to Avoid
                                    </p>
                                    <ul className="space-y-1.5 font-sans">
                                      {m.triageData.avoidActivities && m.triageData.avoidActivities.map((act, idx) => (
                                        <li key={idx} className="text-[#8B949E] text-xs flex items-start gap-1.5 leading-normal">
                                          <span className="text-orange-400/80 shrink-0 font-bold">•</span>
                                          <span>{act}</span>
                                        </li>
                                      ))}
                                      {(!m.triageData.avoidActivities || m.triageData.avoidActivities.length === 0) && (
                                        <li className="text-xs text-[#535C68]">No physical activity restrictions identified.</li>
                                      )}
                                    </ul>
                                  </div>
                                </div>
                              )}

                              {/* Immediate safety Alarm disclaimers */}
                              <div className="bg-rose-950/30 border border-rose-900/30 p-3 rounded-2xl">
                                <p className="text-[10px] text-rose-400 font-bold uppercase leading-none mb-2 flex items-center gap-1.5">
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  Safety Measures & Urgent Indicators
                                </p>
                                <ul className="space-y-1 text-slate-300">
                                  {m.triageData.precautions.map((prec, idx) => (
                                    <li key={idx} className="text-[11px] font-medium leading-relaxed flex items-start gap-1.5">
                                      <span className="text-rose-400 shrink-0 select-none">•</span>
                                      <span>{prec}</span>
                                    </li>
                                  ))}
                                  {m.triageData.precautions.length === 0 && (
                                    <li className="text-[11px] text-[#535C68]">No urgent precautions identified.</li>
                                  )}
                                </ul>
                                <p className="text-[9px] text-[#535C68] leading-normal mt-3 border-t border-[#2D3139] pt-1.5 italic font-sans uppercase">
                                  Disclaimer: Educational draft only. Review immediately with certified clinic credentials before taking.
                                </p>
                              </div>

                            </motion.div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* EMPATHETIC BED-SIDE REASSURANCE STREAM BUBBLE */}
                  {isStreaming && (
                    <div className="flex justify-start w-full">
                      <div className="max-w-[75%] rounded-3xl px-5 py-4 text-left shadow-xl bg-[#15181E] text-[#E1E4E8] border border-[#2D3139] rounded-tl-none space-y-1.5">
                        <div className="flex items-center space-x-1.5">
                          <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
                          <p className="text-[10px] text-blue-400 font-bold uppercase tracking-wider">Compassionate Dialogue Stream</p>
                        </div>
                        <p className="text-sm font-medium leading-relaxed text-[#D1D5DB] whitespace-pre-wrap">
                          {streamedResponseText || 'MediAgent is formulating supportive reassurance feedback...'}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Parallel clinical JSON analyzer calculation state */}
                  {isAnalyzing && (
                    <div className="flex justify-start w-full opacity-70">
                      <div className="max-w-[75%] rounded-2xl px-4 py-3 bg-[#15181E] text-[#8B949E] border border-blue-500/25 flex items-center space-x-3 text-xs font-bold shadow-sm">
                        <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                        <span>Background Agent extracting symptoms, risk ratings, and precautions...</span>
                      </div>
                    </div>
                  )}

                  <div ref={bottomRef} />
                </div>
              )}
            </div>

            {/* Bottom Form - Persistently Visible Footer */}
            <footer className="bg-[#0A0B0D] border-t border-[#1F2228] p-4 shrink-0 flex flex-col gap-3">
              
              {/* Suggestions quick replies */}
              <div className="flex items-center space-x-2 overflow-x-auto pb-1.5 scrollbar-thin">
                <p className="text-[10px] text-[#535C68] font-bold uppercase shrink-0 font-sans">Quick replies:</p>
                <button
                  onClick={() => handleSendMessage('My child woke up with sharp rashes on their shoulder.')}
                  className="text-[11px] bg-[#1A1D23] text-[#8B949E] hover:text-[#E1E4E8] border border-[#2D3139] px-3 py-1 cursor-pointer rounded-full transition-all shrink-0 font-medium hover:bg-[#252A33]"
                >
                  "Pediatric rash..."
                </button>
                <button
                  onClick={() => handleSendMessage('I have intense pressure in my chest when inhaling.')}
                  className="text-[11px] bg-[#1A1D23] text-[#8B949E] hover:text-[#E1E4E8] border border-[#2D3139] px-3 py-1 cursor-pointer rounded-full transition-all shrink-0 font-medium hover:bg-[#252A33]"
                >
                  "Chest pressure..."
                </button>
                <button
                  onClick={() => handleSendMessage("Could you list the precautions for immediate wound bandaging?")}
                  className="text-[11px] bg-[#1A1D23] text-[#8B949E] hover:text-[#E1E4E8] border border-[#2D3139] px-3 py-1 cursor-pointer rounded-full transition-all shrink-0 font-medium hover:bg-[#252A33]"
                >
                  "Wound dressing..."
                </button>
              </div>

              {/* S2S Intercom channel controller panel */}
              {isVoiceCallActive ? (
                <div className="bg-[#060708] text-[#E1E4E8] rounded-3xl p-5 border border-[#1F2228] shadow-xl flex flex-col items-center justify-center space-y-4">
                  <div className="flex items-center space-x-3">
                    <span className="w-3 h-3 rounded-full bg-emerald-500 animate-ping shrink-0" />
                    <p className="text-xs font-bold uppercase tracking-widest text-[#E1E4E8] font-mono">
                      {voiceCallStatus || 'Low-Latency Session Active'}
                    </p>
                  </div>

                  {/* Audio Equalizer */}
                  <div className="flex items-center space-x-1.5 h-6">
                    {[1, 2, 3, 4, 5, 4, 3, 2, 1, 3, 5, 2].map((lvl, index) => (
                      <span
                        key={index}
                        style={{ animationDelay: `${index * 0.08}s` }}
                        className="w-1 bg-blue-500 rounded-full h-full inline-block animate-pulse"
                      />
                    ))}
                  </div>

                  <button
                    onClick={handleStopVoiceCall}
                    className="bg-rose-600 hover:bg-rose-500 text-white px-6 py-2.5 rounded-2xl cursor-pointer text-xs font-bold transition-all shadow-md flex items-center space-x-2"
                  >
                    <MicOff className="w-4 h-4 shrink-0" />
                    <span>Disconnect Audio Link</span>
                  </button>
                </div>
              ) : (
                /* STANDARD INPUT FORM */
                <div className="flex items-center space-x-3 bg-[#15181E] py-2.5 px-3 rounded-2xl border border-[#2D3139]">
                  {/* Image paperclip Vision loader */}
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className={`p-2.5 rounded-xl cursor-pointer hover:bg-[#1C2029] transition-all ${
                      stagedImage ? 'bg-blue-600 text-white hover:bg-blue-500' : 'text-[#8B949E] hover:text-[#E1E4E8]'
                    }`}
                    title="Attach clinical image"
                  >
                    <Paperclip className="w-5 h-5 shrink-0" />
                  </button>
                  <input
                    type="file"
                    accept="image/*"
                    ref={fileInputRef}
                    className="hidden"
                    onChange={handleImageChange}
                  />

                  {/* Staged Vision display banner feedback */}
                  {stagedImage && (
                    <div className="relative border border-blue-500/30 rounded-xl px-2 py-1 bg-blue-950/50 text-blue-300 text-xs font-bold flex items-center space-x-1">
                      <span>Image staged</span>
                      <button
                        onClick={() => setStagedImage(null)}
                        className="p-0.5 text-rose-400 font-bold hover:bg-rose-950 rounded-lg text-[10px]"
                      >
                        ×
                      </button>
                    </div>
                  )}

                  <input
                    type="text"
                    className="flex-grow bg-transparent text-sm text-[#E1E4E8] px-2 border-none outline-none focus:ring-0 placeholder:text-[#535C68]"
                    placeholder={activeSessionId ? "Describe symptoms or ask questions..." : "How can MediAgent help? Type symptoms to start secure assessment..."}
                    value={textVal}
                    onChange={(e) => setTextVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSendMessage();
                    }}
                  />

                  {/* S2S Voice Intercom launch button */}
                  <button
                    onClick={handleStartVoiceCall}
                    className="p-2.5 bg-[#1F2228] text-[#8B949E] hover:bg-[#2D3139] hover:text-[#E1E4E8] rounded-xl cursor-pointer transition-all shrink-0"
                    title="Establish Voice Call Intercom Link"
                  >
                    <Mic className="w-5 h-5 shrink-0 text-blue-400" />
                  </button>

                  {/* Standard send dispatcher link */}
                  <button
                    onClick={() => handleSendMessage()}
                    className="p-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl cursor-pointer transition-all shadow-md shrink-0 font-bold"
                  >
                    <Send className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              )}
            </footer>

          </div>
        </main>
      </div>
    </div>
  );
}
