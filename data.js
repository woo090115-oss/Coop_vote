// Firebase와 주고받는 부분. 화면 코드(ui.js)는 여기 함수만 불러서 써요.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, collection, writeBatch, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig, ADMIN_EMAIL } from "./firebase-config.js";

export const isPreview = false;

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// 후보자 계정은 "아이디@이 도메인" 형태의 가짜 이메일로 만들어요 (실제 메일은 안 보내요)
const CAND_DOMAIN = "vote.example.com";

/* ----- 로그인 ----- */
export const onAuth = (cb) => onAuthStateChanged(auth, cb);
export const roleOf = (u) => (!u ? null : u.email === ADMIN_EMAIL ? "admin" : "candidate");
export const loginAdmin = (pw) => signInWithEmailAndPassword(auth, ADMIN_EMAIL, pw);
export const loginCandidate = (loginId, pw) =>
  signInWithEmailAndPassword(auth, `${loginId.trim().toLowerCase()}@${CAND_DOMAIN}`, pw);
export const logout = () => signOut(auth);

/* ----- 모드 (입후보 모드 / 투표 모드) ----- */
// config/election 문서: open = 투표 모드, registration = 입후보 모드
export async function getModes() {
  const s = await getDoc(doc(db, "config", "election"));
  const d = s.exists() ? s.data() : {};
  return { voting: d.open === true, registration: d.registration === true };
}
export const setMode = (key, value) => setDoc(doc(db, "config", "election"), { [key]: value }, { merge: true });

/* ----- 투표 ----- */
// 두 문서를 한 번에 저장. 하나라도 실패하면 둘 다 저장 안 됨.
// voters: 이름만(투표 여부), ballots: 후보 id만. 둘을 잇는 값이 없어서 누가 누굴 찍었는지 알 수 없음.
export async function submitVote(nameId, candidateId) {
  const batch = writeBatch(db);
  batch.set(doc(db, "voters", nameId), { voted: true });
  batch.set(doc(collection(db, "ballots")), { candidateId });
  await batch.commit();
}

export async function loadAdmin() {
  const [cfg, v, b, m] = await Promise.all([
    getDoc(doc(db, "config", "election")),
    getDocs(collection(db, "voters")),
    getDocs(collection(db, "ballots")),
    getDocs(collection(db, "members")),
  ]);
  const c = cfg.exists() ? cfg.data() : {};
  return {
    open: c.open === true,
    registration: c.registration === true,
    voters: v.docs.map((d) => d.id),
    ballots: b.docs.map((d) => d.data().candidateId),
    members: m.docs.map((d) => d.id),
  };
}

async function deleteAll(name) {
  const snap = await getDocs(collection(db, name));
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}
export async function resetVotes() {
  await deleteAll("ballots");
  await deleteAll("voters");
}

export async function addMembers(names) {
  for (let i = 0; i < names.length; i += 400) {
    const batch = writeBatch(db);
    names.slice(i, i + 400).forEach((n) => batch.set(doc(db, "members", n), { ok: true }));
    await batch.commit();
  }
}

/* ----- 후보 페이지 ----- */
const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
const toList = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder);
const EMPTY = { grade: "", slogan: "", intro: "", pledges: "", links: "" };

// 투표 모드가 켜져 있을 때만 모두에게 읽혀요 (규칙이 막음)
export async function getCandidates() {
  return toList(await getDocs(collection(db, "candidates")));
}
export const getAllCandidates = getCandidates; // 관리자는 모드와 상관없이 읽을 수 있음

// 후보자 본인: 내 계정 상태와 내 페이지
export async function getMyCandidate() {
  const uid = auth.currentUser?.uid;
  if (!uid) return { cand: null, banned: false };
  const [a, c] = await Promise.all([getDoc(doc(db, "accounts", uid)), getDoc(doc(db, "candidates", uid))]);
  return {
    cand: c.exists() ? { id: c.id, ...c.data() } : null,
    banned: a.exists() && a.data().banned === true,
  };
}
// 후보자 본인은 내용 칸만 고칠 수 있어요 (입후보 모드일 때만, 규칙이 막음)
export const updateMyCandidate = (id, content) => updateDoc(doc(db, "candidates", id), content);

// 회원가입: 계정 만들기 + 후보 페이지 만들기 (입후보 모드일 때만 성공)
function authError(e) {
  const code = e?.code || "";
  if (code === "auth/email-already-in-use") return Object.assign(new Error("id-taken"), { code: "id-taken" });
  if (code === "auth/weak-password") return Object.assign(new Error("weak"), { code: "weak" });
  return Object.assign(new Error("unknown"), { code: "unknown" });
}
export async function signupCandidate({ loginId, password, name }) {
  let cred;
  try { cred = await createUserWithEmailAndPassword(auth, `${loginId}@${CAND_DOMAIN}`, password); }
  catch (e) { throw authError(e); }
  const uid = cred.user.uid;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, "accounts", uid), { loginId, banned: false });
    batch.set(doc(db, "candidates", uid), { ...EMPTY, name, order: Date.now() });
    await batch.commit();
  } catch (e) {
    throw Object.assign(new Error("closed"), { code: "closed" });
  }
}
// 탭이 지워진 계정이 새 페이지를 다시 만들 때
export async function createMyPage(name) {
  const user = auth.currentUser;
  const a = await getDoc(doc(db, "accounts", user.uid));
  const batch = writeBatch(db);
  if (!a.exists()) batch.set(doc(db, "accounts", user.uid), { loginId: user.email.split("@")[0], banned: false });
  batch.set(doc(db, "candidates", user.uid), { ...EMPTY, name, order: Date.now() });
  await batch.commit();
}

/* ----- 관리자: 후보와 계정 관리 ----- */
export async function saveCandidate(id, data) {
  if (id) { await setDoc(doc(db, "candidates", id), data); return id; }
  const ref = doc(collection(db, "candidates"));
  await setDoc(ref, data);
  return ref.id;
}
export const patchCandidate = (id, partial) => updateDoc(doc(db, "candidates", id), partial);
export const deleteCandidate = (id) => deleteDoc(doc(db, "candidates", id));
export async function getAccounts() {
  const s = await getDocs(collection(db, "accounts"));
  return s.docs.map((d) => ({ uid: d.id, ...d.data() }));
}
export const banAccount = (uid, banned) => updateDoc(doc(db, "accounts", uid), { banned });
