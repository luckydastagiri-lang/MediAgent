import express from 'express';
import path from 'path';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import {
  initDb,
  getSessions,
  createSession,
  deleteSession,
  updateSessionMeta,
  saveMessage,
  getSessionMessages
} from './serverDb.ts';

// Load environment variables
dotenv.config();

// Ensure the Gemini API Key is loaded and handle client creation lazily
let aiClient: GoogleGenAI | null = null;
function getAi(): GoogleGenAI {
  if (!aiClient) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error('GEMINI_API_KEY environment variable is required. Please set it in the Settings/Secrets panel.');
    }
    aiClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiClient;
}

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '15mb' }));

/**
 * Initialize SQLite Database before handling requests
 */
initDb()
  .then(() => console.log('Relational SQLite Database successfully initialized'))
  .catch((err) => console.error('Database initialization failure:', err));

/**
 * REST API Paths for Session Hierarchy and Persistence
 */

// Retrieve past prescreening sessions (Clinical History)
app.get('/api/sessions', async (req, res) => {
  try {
    const list = await getSessions();
    res.json(list);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to retrieve sessions: ' + error.message });
  }
});

// Create a new session
app.post('/api/sessions', async (req, res) => {
  const { id, title } = req.body;
  if (!id || !title) {
    return res.status(400).json({ error: 'Missing required session id or title' });
  }
  try {
    await createSession(id, title);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to create session: ' + error.message });
  }
});

// Delete a session
app.delete('/api/sessions/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await deleteSession(id);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to delete session: ' + error.message });
  }
});

// Get session messages sequence
app.get('/api/sessions/:id/messages', async (req, res) => {
  const { id } = req.params;
  try {
    const msgs = await getSessionMessages(id);
    // Parse triageData for the frontend
    const formatted = msgs.map((m) => ({
      ...m,
      triageData: m.triageData ? JSON.parse(m.triageData) : null
    }));
    res.json(formatted);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch session messages: ' + error.message });
  }
});

// Save interaction payload messages manually
app.post('/api/sessions/:id/messages', async (req, res) => {
  const { id: sessionId } = req.params;
  const { id, role, content, imageUrl, triageData, audioUrl, modalityUsed } = req.body;

  if (!id || !role || content === undefined) {
    return res.status(400).json({ error: 'Missing message id, role, or content' });
  }

  try {
    await saveMessage(id, sessionId, role, content, imageUrl, triageData, audioUrl, modalityUsed);
    // Update session timestamp and optionally save evaluated risk level if provided
    await updateSessionMeta(sessionId, triageData?.riskLevel || null);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Persisting message failed: ' + error.message });
  }
});

/**
 * helper to format data url strings into GenAI inline parts
 */
function extractImagePart(dataUrlString: string) {
  const match = dataUrlString.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return {
    inlineData: {
      mimeType: match[1],
      data: match[2]
    }
  };
}

/**
 * Agent 1: SSE Streaming comforting conversational triage (Bedside manners)
 */
app.post('/api/chat/stream', async (req, res) => {
  const { messages, language, lastMessageImage } = req.body;

  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'Missing formatted conversation messages list' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  try {
    const ai = getAi();
    // Map previous conversation blocks
    const chatParts: any[] = [];

    // Inject system-level instruction
    const sysInstruction = `You are MediAgent, an empathetic, caring, and professional telemedicine triage prescreener.
Your primary role is to provide compassionate, reassuring, and clear medical reassurance directly.
Make sure to address the user in the language specified: "${language || 'Auto-Detect'}".
IMPORTANT: If the language is "Auto-Detect" or any generic choice, dynamically evaluate the grammar, script, vocabulary, and character set of the user's latest statement and respond natively in that exact same language (e.g. English, Telugu, Spanish, Kannada, French, German, Urdu, Bengali, Hindi, Arabic, Japanese, Chinese, Turkish, etc.). Support all regional and world languages organically and flawlessly to maintain high quality clinical comfort.
Acknowledge any pain, fear, or visual items (e.g. skin conditions or prescription labels if provided in visual uploads).
Be supportive and state that you are actively analyzing their case concurrently. Keep it focused on primary support. Do NOT diagnose definitively here. Use comforting statements.`;

    // Process history
    messages.forEach((msg: any) => {
      chatParts.push({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.content }]
      });
    });

    // If an image was attached in the user's latest interaction, append it as inlineData
    if (lastMessageImage) {
      const imgPart = extractImagePart(lastMessageImage);
      if (imgPart) {
        // Appends the image to the last user message entry
        const lastUserIdx = [...chatParts].reverse().findIndex((c) => c.role === 'user');
        if (lastUserIdx !== -1) {
          const actIdx = chatParts.length - 1 - lastUserIdx;
          chatParts[actIdx].parts.push(imgPart);
        }
      }
    }

    // Call generateContentStream
    const responseStream = await ai.models.generateContentStream({
      model: 'gemini-3.5-flash',
      contents: chatParts,
      config: {
        systemInstruction: sysInstruction,
        temperature: 0.7
      }
    });

    for await (const chunk of responseStream) {
      const text = chunk.text;
      if (text) {
        res.write(`data: ${JSON.stringify({ text })}\n\n`);
      }
    }

    res.write('data: [DONE]\n\n');
    res.end();
  } catch (error: any) {
    console.error('SSE Stream error:', error);
    res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
    res.end();
  }
});

/**
 * Agent 2: Background clinical reasoning analyzer (JSON output structure)
 */
app.post('/api/chat/analyze', async (req, res) => {
  const { messages, lastMessageImage } = req.body;

  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'Missing conversation messages' });
  }

  try {
    const ai = getAi();
    const analysisParts: any[] = [];
    messages.forEach((msg: any) => {
      analysisParts.push({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.content }]
      });
    });

    if (lastMessageImage) {
      const imgPart = extractImagePart(lastMessageImage);
      if (imgPart) {
        const lastUserIdx = [...analysisParts].reverse().findIndex((c) => c.role === 'user');
        if (lastUserIdx !== -1) {
          const actIdx = analysisParts.length - 1 - lastUserIdx;
          analysisParts[actIdx].parts.push(imgPart);
        }
      }
    }

    // Enforce strict extraction of symptoms, medications, precautions, estimated risk, foods to avoid, and activities to avoid
    const sysPrompt = `You are a strict, top-tier clinical reasoning analyzer in a telemedicine triaging conduit.
Analyze the user description and any visual image attached to isolate:
- The Patient's main symptoms details
- High-quality draft recuperative active ingredients/medications or common over-the-counter options (add mild clear disclaimers that these are educational suggestions for their physician to review)
- Essential safety precautions or warnings (including when they should immediately seek ER or urgent care services)
- An calculated risk level rating ('Low' | 'Medium' | 'High') depending on the clinical severity described. No other values allowed.
- A concise clinical structured summary outlining key findings.
- Foods and dietary items to avoid during sickness or recovery (e.g. cold foods, specific allergens, oily foods, dairy if diarrhea, spicy foods if ulcers, caffeine, alcohol, etc.)
- Physical activities, habits, or postures to avoid during recovery (e.g. heavy lifting, exposure to dust, screen-time if migraines, strenuous cardio, etc.)

Return ONLY correct and valid JSON mapping explicitly to the specified schema. Dont add extra descriptions.`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: analysisParts,
      config: {
        systemInstruction: sysPrompt,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            riskLevel: {
              type: Type.STRING,
              description: 'The overall clinical risk level evaluation. Must be either "Low", "Medium", or "High".'
            },
            summary: {
              type: Type.STRING,
              description: 'Comforting, brief, clinical diagnostic summary outlining findings.'
            },
            symptoms: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Isolated clinical symptoms.'
            },
            medications: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Draft medication and active ingredients for clinical consideration.'
            },
            precautions: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Crucial immediate safety measures, alarms, or urgent emergency indicators.'
            },
            avoidFoods: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Specific foods, drinks, or ingredients the patient should avoid during this illness.'
            },
            avoidActivities: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Specific physical activities, postures, environments, or habits the patient should avoid or restrict.'
            }
          },
          required: ['riskLevel', 'summary', 'symptoms', 'medications', 'precautions', 'avoidFoods', 'avoidActivities']
        }
      }
    });

    const parsedJson = JSON.parse(response.text?.trim() || '{}');
    res.json(parsedJson);
  } catch (error: any) {
    console.error('Analyzer error:', error);
    res.status(500).json({ error: 'Clinical analyzer failed: ' + error.message });
  }
});

/**
 * Text-to-Speech playback converter API (Standard TTS)
 */
app.post('/api/tts', async (req, res) => {
  const { text } = req.body;
  if (!text) {
    return res.status(400).json({ error: 'TTS content text is empty' });
  }

  try {
    const ai = getAi();
    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-tts-preview',
      contents: [{ parts: [{ text: `Read cleanly, clearly, and supportively: ${text}` }] }],
      config: {
        responseModalities: ['AUDIO'] as any,
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' }
          }
        }
      }
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (base64Audio) {
      res.json({ base64Audio });
    } else {
      res.status(500).json({ error: 'No audio generated by the speech model' });
    }
  } catch (error: any) {
    console.error('TTS model error:', error);
    res.status(500).json({ error: 'Speech generation failed: ' + error.message });
  }
});

// Setup Node HTTP server
const httpServer = createServer(app);
const wss = new WebSocketServer({ noServer: true });

// Intercept WebSocket upgrade requests on /live
httpServer.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '', `http://${request.headers.host}`).pathname;
  if (pathname === '/live') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

/**
 * S2S Real-Time low-latency audio stream server mapping to Live API WebSocket
 */
wss.on('connection', async (clientWs) => {
  console.log('Client WebSocket established for Live S2S Prescreening');
  let session: any = null;

  try {
    const ai = getAi();
    session = await ai.live.connect({
      model: 'gemini-3.1-flash-live-preview',
      callbacks: {
        onmessage: (message) => {
          // Relays output speaker raw PCM chunk
          const audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
          if (audio) {
            clientWs.send(JSON.stringify({ type: 'audio', audio }));
          }
          if (message.serverContent?.interrupted) {
            clientWs.send(JSON.stringify({ type: 'interrupted' }));
          }
        },
        onclose: () => {
          console.log('Gemini speech connection ended');
        },
        onerror: (err) => {
          console.error('Gemini speech session error:', err);
        }
      },
      config: {
        responseModalities: ['AUDIO'] as any,
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Zephyr' }
          }
        },
        systemInstruction: `You are MediAgent, a warm, reassuring, and highly expert clinical triage chatbot.
This is a live spoken voice call. Be brief and highly conversational. Keep replies under 2-3 sentences.
Comfort the user, ask simple, gentle diagnostic questions, and reassure them that their case is being tracked securely.`
      }
    });

    clientWs.on('message', (rawMsg) => {
      try {
        const msg = JSON.parse(rawMsg.toString());
        if (msg.audio && session) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' }
          });
        }
      } catch (err) {
        console.error('PCM ws input relay failure:', err);
      }
    });
  } catch (error) {
    console.error('Connecting S2S live flow failure:', error);
  }

  clientWs.on('close', () => {
    console.log('Client Live speech socket disconnected');
    if (session) {
      session.close().catch(() => {});
    }
  });
});

/**
 * Vite Assets Pipeline & SPA static assets middleware serving
 */
async function bootUp() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MediAgent Full-Stack Application successfully running on http://localhost:${PORT}`);
  });
}

bootUp();
