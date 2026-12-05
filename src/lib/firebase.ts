import { initializeApp } from 'firebase/app';
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword,
  onAuthStateChanged, 
  User 
} from 'firebase/auth';
import { 
  getFirestore, 
  collection, 
  doc, 
  getDocs, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  onSnapshot,
  serverTimestamp,
  getDocFromServer
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Initial connection test
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if(error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
testConnection();

// Bridge: Authenticate against existing Firebase Auth account without hardcoding secrets in public source.
const getPasswordForPasscode = (passcode: string) => passcode.length >= 6 ? passcode : passcode.padEnd(6, '0');

export const loginWithPasscode = async (passcode: string) => {
  const normalizedPasscode = passcode.trim().toUpperCase();
  if (!normalizedPasscode) {
    throw new Error('Passcode cannot be empty');
  }
  const password = getPasswordForPasscode(normalizedPasscode);

  // Demo account
  if (normalizedPasscode === 'TEST') {
    const demoEmail = 'test@wabibalance.local';
    try {
      return await signInWithEmailAndPassword(auth, demoEmail, password);
    } catch (err: any) {
      if (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-credential') {
        return await createUserWithEmailAndPassword(auth, demoEmail, password);
      }
      throw err;
    }
  }

  // Try primary owner account first (validated server-side by Firebase Auth)
  try {
    return await signInWithEmailAndPassword(auth, 'user@wabibalance.local', password);
  } catch {
    // Fallback to passcode-derived account email if a custom account exists
    return await signInWithEmailAndPassword(auth, `${normalizedPasscode.toLowerCase()}@wabibalance.local`, password);
  }
};

export const logout = () => auth.signOut();
