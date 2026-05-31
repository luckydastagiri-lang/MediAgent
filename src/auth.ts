import { initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged, User } from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/spreadsheets');

let isSigningIn = false;
let cachedAccessToken: string | null = typeof window !== 'undefined' ? localStorage.getItem('mediagent_access_token') : null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      const activeToken = cachedAccessToken || '';
      if (onAuthSuccess) onAuthSuccess(user, activeToken);
    } else {
      cachedAccessToken = null;
      if (typeof window !== 'undefined') {
        localStorage.removeItem('mediagent_access_token');
      }
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain access token from Google Auth');
    }
    cachedAccessToken = credential.accessToken;
    if (typeof window !== 'undefined') {
      localStorage.setItem('mediagent_access_token', cachedAccessToken);
    }
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    console.error('Google Sign-in failed:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logout = async () => {
  await auth.signOut();
  cachedAccessToken = null;
  if (typeof window !== 'undefined') {
    localStorage.removeItem('mediagent_access_token');
  }
};

/**
 * Audit logs the login occurrence to the user-provided Google Sheet ID.
 */
export const logSignInToSheet = async (sheetId: string, email: string, name: string): Promise<{ success: boolean; message: string }> => {
  const token = await getAccessToken();
  if (!token) {
    return { success: false, message: 'OAuth Access Token not available. Re-authenticate.' };
  }

  const timestamp = new Date().toISOString();
  const values = [[timestamp, email, name, 'Logged in to MediAgent Telescreener']];

  // Try appending to Sheet1!A:D first, then fallback to general A:D
  const rangesToTry = ['Sheet1!A:D', 'A:D'];
  let lastErrorMsg = '';

  for (const range of rangesToTry) {
    try {
      const response = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            values,
          }),
        }
      );

      if (response.ok) {
        return { success: true, message: `Successfully logged sign-in to range: ${range}` };
      } else {
        const errData = await response.json().catch(() => ({}));
        lastErrorMsg = errData?.error?.message || response.statusText;
      }
    } catch (err: any) {
      lastErrorMsg = err?.message || String(err);
    }
  }

  return {
    success: false,
    message: `Sheets API error: ${lastErrorMsg || 'Unable to write to sheet. Check your Sheet ID/permissions.'}`,
  };
};
