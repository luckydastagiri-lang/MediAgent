export interface TriageResult {
  riskLevel: 'Low' | 'Medium' | 'High';
  summary: string;
  symptoms: string[];
  medications: string[];
  precautions: string[];
  avoidFoods?: string[];
  avoidActivities?: string[];
}

export interface Message {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  imageUrl?: string; // base64 or path
  triageData?: TriageResult | null;
  audioUrl?: string; // Standard HTML5 compatible base64 or path
  modalityUsed?: 'text' | 'image' | 'voice';
}

export interface Session {
  id: string;
  title: string;
  createdAt: string;
  lastActive: string;
  riskLevel?: 'Low' | 'Medium' | 'High' | null;
}

export interface UserProfile {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}
