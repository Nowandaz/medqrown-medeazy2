// Pay-per-CAT links: emailed link + registration number opens one exam, nothing else.
// Run like e2e-stage14.mjs (local server, EMAIL_OUTBOX_ONLY=true, staging DB).
import { Session, accounts, check, failureCount, nairobi, RUN, lastEmailTo } from "./e2e-lib.mjs";

const admin = new Session();
check("admin login", (await admin.call("POST", "/api/admin/login", { email: accounts.QA_ADMIN_EMAIL, password: accounts.QA_ADMIN_PASSWORD })).status === 200);

const classId = (await admin.call("POST", "/api/admin/classes", { name: `QA CAT Links ${RUN}`, description: "Pay-per-CAT QA" })).data.id;
const makeExam = async (title, opensIn) => {
  const exam = (await admin.call("POST", "/api/exams", {
    title: `${title} ${RUN}`, classId, opensAt: nairobi(opensIn), closesAt: nairobi(opensIn + 240), durationMinutes: 30, status: "active", autoMarkEnabled: false,
  })).data;
  for (const i of [1, 2]) {
    await admin.call("POST", `/api/exams/${exam.id}/questions`, { type: "mcq", content: `QA link question ${i}`, marks: 1, options: ["A", "B", "C", "D", "E"].map((content, j) => ({ content, isCorrect: j === 0 })) });
  }
  return exam;
};
const exam = await makeExam("QA Link CAT", -1);

// ---------- 1. paste rows from a form spreadsheet ----------
const jane = { name: "QA Jane Link", email: `qa-link-jane-${RUN}@medeazy.test`, reg: `H31/1${RUN}/2023` };
const brian = { name: "QA Brian Link", email: `qa-link-brian-${RUN}@medeazy.test`, reg: `H31/2${RUN}/2023` };
const text = [
  `${jane.name}\t${jane.email}\t${jane.reg.toLowerCase()}`,
  `${brian.reg}, ${brian.name}, ${brian.email.toUpperCase()}`,
  "No Email Person, H31/9/2023",
  `QA No Reg, qa-noreg-${RUN}@medeazy.test`,
].join("\n");
const preview = (await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/preview`, { text })).data.rows;
// A Google Forms style CSV file: columns found by title, extra columns ignored, quoted name with a comma.
const csvText = "﻿Timestamp,Email Address,Full Name,Phone Number,Registration Number,M-Pesa Code\r\n"
  + `12/4/2026 10:23:11,${jane.email.toUpperCase()},"Link, QA Jane",0712345678,${jane.reg},SLK4H7R2T1\r\n`
  + `12/4/2026 10:25:40,${brian.email},${brian.name},254798765432,,SLK4H7R2T2\r\n`;
const csv = (await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/preview`, { text: csvText })).data;
check("csv: columns found by their titles", csv.columns?.regNumber === "Registration Number" && csv.columns?.email === "Email Address" && csv.columns?.name === "Full Name", JSON.stringify(csv.columns));
check("csv: phone and timestamp not mistaken for the reg number; quoted name kept whole", csv.rows.length === 2
  && csv.rows[0].regNumber === jane.reg.toUpperCase() && csv.rows[0].name === "Link, QA Jane" && csv.rows[0].email === jane.email, JSON.stringify(csv.rows[0]));
check("csv: empty reg number cell flagged, not filled from the phone column", csv.rows[1].error === "No registration number", JSON.stringify(csv.rows[1]));
check("preview: pasted rows without titles, 4 rows", preview.length === 4, JSON.stringify(preview));
check("preview: any column order, reg number upper-cased", preview[0].regNumber === jane.reg.toUpperCase() && preview[1].email === brian.email && preview[1].name === brian.name);
check("preview: missing email / reg number flagged", preview[2].error === "No email address" && preview[3].error === "No registration number");
const added = await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links`, { text, send: true });
check("add: 2 students added", added.status === 200 && added.data.added === 2, JSON.stringify(added.data).slice(0, 200));
const links = (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data;
const linkOf = (p) => links.find((l) => l.email === p.email);
check("list: both emailed, not yet opened", links.length === 2 && links.every((l) => l.sentAt && !l.firstOpenedAt));
const email = lastEmailTo(jane.email) || "";
const tokenOf = (p) => linkOf(p).link.split("/cat/")[1];
check("email: has Jane's personal link", email.includes(`/cat/${tokenOf(jane)}`), email.slice(0, 300));
const again = await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links`, { text: `${jane.name}, ${jane.email}, ${jane.reg}`, send: false });
check("add again: no duplicate, same link", again.data.added === 1 && (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data.length === 2
  && (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data.find((l) => l.email === jane.email).link === linkOf(jane).link);

// ---------- 2. Jane opens her link ----------
const s = new Session();
const view = await s.call("GET", `/api/cat-link/${tokenOf(jane)}`);
check("link: shows the CAT, open", view.status === 200 && view.data.state === "open" && view.data.examTitle === exam.title, JSON.stringify(view.data));
check("link: made-up token refused", (await s.call("GET", "/api/cat-link/not-a-real-token-at-all-xx")).status === 404);
check("verify: Brian's reg number on Jane's link refused", (await s.call("POST", `/api/cat-link/${tokenOf(jane)}/verify`, { regNumber: brian.reg })).status === 401);
const ok = await s.call("POST", `/api/cat-link/${tokenOf(jane)}/verify`, { regNumber: ` ${jane.reg.toLowerCase().replace(/\//g, "-")} ` });
check("verify: reg number typed loosely (lower case, dashes) accepted", ok.status === 200, JSON.stringify(ok.data));
const session = (await s.call("GET", "/api/student/session")).data;
check("session: exam-only, via link", session?.examId === exam.id && session?.viaLink === true, JSON.stringify(session));
check("no portal: /api/student/me refused", (await s.call("GET", "/api/student/me")).status === 401);
check("no portal: dashboard refused", (await s.call("GET", "/api/student/dashboard")).status === 401);
check("no results before submitting", (await s.call("GET", `/api/student/exams/${exam.id}/results`)).status === 404);
const info = await s.call("GET", "/api/student/exam-info");
check("exam-info works (no class membership or subscription)", info.status === 200 && info.data.title === exam.title, `${info.status} ${JSON.stringify(info.data).slice(0, 150)}`);

// ---------- 3. sit the CAT ----------
const start = await s.call("POST", "/api/student/start-exam");
check("start-exam", start.status === 200 && start.data.attemptId, `${start.status} ${JSON.stringify(start.data).slice(0, 150)}`);
const attemptId = start.data.attemptId;
check("admin sees Jane writing", (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data.find((l) => l.email === jane.email).attemptStatus === "in_progress");
let q = start.data.question;
for (let index = 0; q; index++) {
  await s.call("POST", "/api/student/save-answer", { attemptId, questionId: q.id, answer: String(q.options[0].id) });
  const next = await s.call("POST", "/api/student/next-question", { attemptId, expectedCurrentQuestionIndex: index });
  q = next.status === 200 ? (next.data?.question ?? null) : null;
}
const submit = await s.call("POST", "/api/student/submit-exam", { attemptId });
check("submit-exam", submit.status === 200, `${submit.status} ${JSON.stringify(submit.data).slice(0, 150)}`);
check("one sitting: no second attempt from the same session", (await s.call("POST", "/api/student/start-exam")).status === 403);
const done = await s.call("GET", "/api/cat-link-session");
check("done page: submitted", done.status === 200 && done.data.attemptStatus === "submitted", JSON.stringify(done.data));
check("link afterwards: says already submitted", (await new Session().call("GET", `/api/cat-link/${tokenOf(jane)}`)).data.state === "submitted");
const ranking = (await admin.call("GET", `/api/exams/${exam.id}/rankings`)).data;
check("admin results include Jane", Array.isArray(ranking) && JSON.stringify(ranking).includes(jane.name), JSON.stringify(ranking).slice(0, 200));

// ---------- 4. wrong reg number 5 times locks the link; admin can unlock ----------
const b = new Session();
for (let i = 0; i < 5; i++) await b.call("POST", `/api/cat-link/${tokenOf(brian)}/verify`, { regNumber: "H31/00000/2000" });
check("lock: 6th try refused even with the right number", (await b.call("POST", `/api/cat-link/${tokenOf(brian)}/verify`, { regNumber: brian.reg })).status === 429);
await admin.call("PATCH", `/api/admin/cat-links/${linkOf(brian).id}`, { unlock: true });
check("lock: admin unlock lets Brian in", (await b.call("POST", `/api/cat-link/${tokenOf(brian)}/verify`, { regNumber: brian.reg })).status === 200);

// ---------- 5. switch off, fix a reg number, not-yet-open CAT ----------
await admin.call("PATCH", `/api/admin/cat-links/${linkOf(brian).id}`, { revoked: true });
const off = new Session();
check("switched off: link says so", (await off.call("GET", `/api/cat-link/${tokenOf(brian)}`)).data.state === "revoked");
check("switched off: open session can't start the exam", (await b.call("POST", "/api/student/start-exam")).status === 403);
await admin.call("PATCH", `/api/admin/cat-links/${linkOf(brian).id}`, { revoked: false, regNumber: "H31/77777/2023" });
check("reg number corrected by admin is the one that works", (await off.call("POST", `/api/cat-link/${tokenOf(brian)}/verify`, { regNumber: "h31 77777 2023" })).status === 200);
const later = await makeExam("QA Later CAT", 90);
await admin.call("POST", `/api/admin/exams/${later.id}/cat-links`, { text: `${jane.name}, ${jane.email}, ${jane.reg}`, send: false });
const laterLink = (await admin.call("GET", `/api/admin/exams/${later.id}/cat-links`)).data[0];
const laterToken = laterLink.link.split("/cat/")[1];
check("separate CAT: Jane gets a different link", laterToken !== tokenOf(jane));
check("not open yet: link says so", (await new Session().call("GET", `/api/cat-link/${laterToken}`)).data.state === "not_open");
check("not open yet: can't sign in", (await new Session().call("POST", `/api/cat-link/${laterToken}/verify`, { regNumber: jane.reg })).status === 409);

// ---------- 6. results: same link + reg number, the normal results endpoint ----------
const r = new Session();
const back = await r.call("POST", `/api/cat-link/${tokenOf(jane)}/verify`, { regNumber: jane.reg });
check("results: link + reg number signs in after submitting", back.status === 200 && back.data.attemptStatus === "submitted" && back.data.examId === exam.id, JSON.stringify(back.data));
check("results: wrong reg number still refused", (await new Session().call("POST", `/api/cat-link/${tokenOf(jane)}/verify`, { regNumber: brian.reg })).status === 401);
const pending = await r.call("GET", `/api/student/exams/${exam.id}/results`);
check("results: not shown before release", pending.status === 200 && pending.data.released === false, JSON.stringify(pending.data).slice(0, 120));
check("results email: refused before release", (await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/results-email`, {})).status === 409);
// Results can only be released once the CAT has closed.
const closed = await admin.call("PATCH", `/api/exams/${exam.id}`, { opensAt: nairobi(-120), closesAt: nairobi(-1) });
check("admin closes the CAT", closed.status === 200, `${closed.status} ${JSON.stringify(closed.data).slice(0, 150)}`);
check("closed CAT: Jane's link still opens her results form", (await new Session().call("GET", `/api/cat-link/${tokenOf(jane)}`)).data.state === "submitted");
const release = await admin.call("POST", `/api/admin/exams/${exam.id}/results/release`, { released: true });
check("admin releases results", release.status === 200, `${release.status} ${JSON.stringify(release.data).slice(0, 150)}`);
const shown = await r.call("GET", `/api/student/exams/${exam.id}/results`);
check("results: score and marked answers shown", shown.data.released === true && shown.data.percentage === 100 && shown.data.questions?.length === 2, JSON.stringify(shown.data).slice(0, 150));
check("results session: still no portal", (await r.call("GET", "/api/student/me")).status === 401 && (await r.call("GET", "/api/student/dashboard")).status === 401);
check("results session: other exams' results refused", (await r.call("GET", `/api/student/exams/${later.id}/results`)).status === 401);
check("results session: can't start another attempt", (await r.call("POST", "/api/student/start-exam")).status === 403);
const mailed = await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/results-email`, {});
check("results email: goes to the 1 submitted student", mailed.status === 200 && mailed.data.sent + mailed.data.failed === 1, JSON.stringify(mailed.data));
const resultsEmail = lastEmailTo(jane.email) || "";
check("results email: carries Jane's link", resultsEmail.includes("cat_results_link") && resultsEmail.includes(`/cat/${tokenOf(jane)}`), resultsEmail.slice(0, 200));

// ---------- 7. clear students from a CAT ----------
const all = (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data;
check("clear: needs a selection", (await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/clear`, {})).status === 400);
const cleared = await admin.call("POST", `/api/admin/exams/${exam.id}/cat-links/clear`, { linkIds: all.map((l) => l.id) });
check("clear: both cleared; Brian (nothing else) removed, Jane (has another CAT) kept", cleared.status === 200 && cleared.data.cleared === 2 && cleared.data.studentsRemoved === 1, JSON.stringify(cleared.data));
check("clear: list is empty", (await admin.call("GET", `/api/admin/exams/${exam.id}/cat-links`)).data.length === 0);
check("clear: answers and marks gone from results", (await admin.call("GET", `/api/exams/${exam.id}/rankings`)).data.length === 0);
check("clear: old link no longer works", (await new Session().call("GET", `/api/cat-link/${tokenOf(jane)}`)).status === 404);
check("clear: open results session ends", (await r.call("GET", `/api/student/exams/${exam.id}/results`)).status === 401);
check("clear: Jane's other CAT link untouched", (await admin.call("GET", `/api/admin/exams/${later.id}/cat-links`)).data.length === 1);
await admin.call("POST", `/api/admin/exams/${later.id}/cat-links/clear`, { all: true });

console.log(`\n${failureCount() ? `${failureCount()} FAILED` : "ALL PASSED"}`);
process.exit(failureCount() ? 1 : 0);
