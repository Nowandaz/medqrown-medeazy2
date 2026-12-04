import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { Express, RequestHandler } from "express";
import { pool } from "./db";
import { sendLoggedEmail } from "./stage11-email";
import { inviteOrigin } from "./stage4";

/**
 * Pay-per-CAT access links.
 *
 * Students who paid for a single CAT get an email with a link unique to them and that CAT.
 * Opening it and typing their registration number signs them into that one exam only:
 * no class membership or subscription is needed, and no other part of the portal opens.
 * The link works while the CAT is open and lets them sit it once (an unfinished attempt resumes).
 * After submitting, the same link (plus registration number) shows their results once released.
 *
 * Tokens are stored as-is so admins can copy a link to send on WhatsApp without breaking the
 * emailed one; a token alone is not enough to get in, the registration number is also required.
 */

const MAX_TRIES = 5;
const MAX_ROWS = 1000;
const LOCK_MINUTES = 15;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "h31/1234/2023 " and "H31-1234-2023" are the same registration number. */
export function normalizeRegNumber(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function migrateCatLinks(): Promise<void> {
  await pool.query(`
    ALTER TABLE students ADD COLUMN IF NOT EXISTS reg_number TEXT;
    CREATE TABLE IF NOT EXISTS medqrown_cat_links (
      id SERIAL PRIMARY KEY,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      sent_at TIMESTAMPTZ,
      send_status TEXT,
      first_opened_at TIMESTAMPTZ,
      failed_tries INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_by INTEGER REFERENCES admins(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (exam_id, student_id)
    );
    CREATE INDEX IF NOT EXISTS medqrown_cat_links_exam_idx ON medqrown_cat_links(exam_id);
    ALTER TABLE medqrown_cat_links ADD COLUMN IF NOT EXISTS results_sent_at TIMESTAMPTZ;
  `);
  await pool.query(
    `INSERT INTO medqrown_email_templates (template_key, name, subject, body)
     VALUES ($1, $2, $3, $4) ON CONFLICT (template_key) DO NOTHING`,
    [
      "cat_results_link",
      "CAT results link (pay-per-CAT)",
      "Your results for {exam_name} are ready",
      "Hello {student_name},\n\nYour results for {exam_name} are ready.\n\nOpen your personal link and enter your registration number to see your score and the marked answers:\n{access_link}\n\nThis link is only for you. Please don't share it.\n\nMedQrown MedEazy",
    ],
  );
  await pool.query(
    `INSERT INTO medqrown_email_templates (template_key, name, subject, body)
     VALUES ($1, $2, $3, $4) ON CONFLICT (template_key) DO NOTHING`,
    [
      "cat_access_link",
      "CAT access link (pay-per-CAT)",
      "Your link for {exam_name}",
      "Hello {student_name},\n\nHere is your personal link for {exam_name}.\nOpens: {opens_at}\nCloses: {closes_at}\n\nOpen it when the CAT opens and enter your registration number to start:\n{access_link}\n\nThis link is only for you. Please don't share it.\n\nMedQrown MedEazy",
    ],
  );
}

/** True when the student holds a working CAT link for this exam (used by the exam access check). */
export async function hasActiveCatLink(examId: number, studentId: number): Promise<boolean> {
  const { rows } = await pool.query(
    "SELECT 1 FROM medqrown_cat_links WHERE exam_id = $1 AND student_id = $2 AND revoked_at IS NULL",
    [examId, studentId],
  );
  return !!rows[0];
}

const newToken = () => crypto.randomBytes(24).toString("base64url");
const linkUrl = (origin: string, token: string) => `${origin}/cat/${token}`;

function nairobiTime(value: Date | string | null): string {
  if (!value) return "to be announced";
  return new Date(value).toLocaleString("en-GB", {
    timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

/** Splits CSV/TSV text into rows of cells; quoted cells may hold the delimiter, quotes ("") and line breaks. */
function splitRows(text: string): { line: number; cells: string[] }[] {
  const raw = String(text ?? "");
  const source = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // Excel/Sheets byte-order mark
  // Worked out per row, so pasted rows can mix tabs (from a sheet) and commas (typed).
  const delimiterAt = (start: number) => {
    const end = source.indexOf("\n", start);
    const rowText = source.slice(start, end < 0 ? source.length : end);
    const count = (char: string) => rowText.split(char).length - 1;
    return count("\t") ? "\t" : count(";") > count(",") ? ";" : ",";
  };
  let delimiter = delimiterAt(0);
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some(Boolean)) rows.push({ line: rowLine, cells });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "\n") line++;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && !cell.trim()) quoted = true;
    else if (char === delimiter) { cells.push(cell.trim()); cell = ""; }
    else if (char === "\n") { endRow(); rowLine = line; delimiter = delimiterAt(i + 1); }
    else if (char !== "\r") cell += char;
  }
  endRow();
  return rows;
}

const HEADER_EMAIL = /e-?mail/i;
const HEADER_REG = /\breg|registration|admission|\badm\b|student\s*(id|no|number)/i;
const HEADER_NAME = /name/i;

/**
 * Students from a CSV file or rows pasted from a spreadsheet.
 *
 * With a header row (e.g. a Google Forms export) the Email, Registration number and Name columns
 * are found by their titles and every other column (timestamp, phone, M-Pesa code...) is ignored;
 * "First name" and "Last name" columns are joined. Without a usable header, columns can be in any
 * order: the cell with "@" is the email, the one with the most digits is the registration number,
 * and the rest is the name.
 */
export function parseStudentLines(text: string) {
  const rows: { line: number; name: string; email: string; regNumber: string; error?: string }[] = [];
  const parsed = splitRows(text);
  const first = parsed[0]?.cells ?? [];
  const hasHeader = parsed.length > 0 && !first.some((cell) => cell.includes("@"))
    && (first.some((cell) => HEADER_EMAIL.test(cell)) || !first.some((cell) => /\d/.test(cell)));
  const emailColumn = hasHeader ? first.findIndex((cell) => HEADER_EMAIL.test(cell)) : -1;
  const regColumn = hasHeader ? first.findIndex((cell) => HEADER_REG.test(cell)) : -1;
  const nameColumns = hasHeader
    ? first.map((cell, i) => (HEADER_NAME.test(cell) && !HEADER_EMAIL.test(cell) && i !== regColumn ? i : -1)).filter((i) => i >= 0)
    : [];
  // Trust the titles only when all three were found; otherwise work each row out from its cells.
  const byHeader = emailColumn >= 0 && regColumn >= 0 && nameColumns.length > 0;
  const digits = (cell: string) => cell.replace(/\D/g, "").length;

  for (const { line, cells } of hasHeader ? parsed.slice(1) : parsed) {
    let email: string;
    let regNumber: string;
    let name: string;
    if (byHeader) {
      email = cells[emailColumn] ?? "";
      regNumber = cells[regColumn] ?? "";
      name = nameColumns.map((i) => cells[i] ?? "").filter(Boolean).join(" ");
    } else {
      const filled = cells.filter(Boolean);
      email = filled.find((cell) => cell.includes("@")) ?? "";
      const rest = filled.filter((cell) => cell !== email);
      // The cell with the most digits, so a name like "Mary 2" isn't taken for the reg number.
      regNumber = rest.filter((cell) => digits(cell) > 0).sort((a, b) => digits(b) - digits(a))[0] ?? "";
      name = rest.filter((cell) => cell !== regNumber).join(" ");
    }
    const row = {
      line, name: name.replace(/\s+/g, " ").trim(), email: email.trim().toLowerCase(),
      regNumber: regNumber.toUpperCase().replace(/\s+/g, ""),
    };
    const error = !row.email ? "No email address"
      : !EMAIL_PATTERN.test(row.email) ? "Email doesn't look right"
      : !row.regNumber ? "No registration number"
      : normalizeRegNumber(row.regNumber).length < 4 ? "Registration number is too short"
      : !row.name ? "No name" : undefined;
    rows.push(error ? { ...row, error } : row);
  }
  return {
    rows,
    columns: byHeader
      ? { email: first[emailColumn], regNumber: first[regColumn], name: nameColumns.map((i) => first[i]).join(" + ") }
      : null,
  };
}

async function sendLink(origin: string, link: { id: number; token: string; name: string; email: string; examTitle: string; opensAt: any; closesAt: any }) {
  const result = await sendLoggedEmail({
    to: link.email,
    templateKey: "cat_access_link",
    variables: {
      student_name: link.name.split(" ")[0] || link.name,
      exam_name: link.examTitle,
      opens_at: nairobiTime(link.opensAt),
      closes_at: nairobiTime(link.closesAt),
      access_link: linkUrl(origin, link.token),
    },
  });
  await pool.query(
    "UPDATE medqrown_cat_links SET sent_at = CURRENT_TIMESTAMP, send_status = $2 WHERE id = $1",
    [link.id, result.status],
  );
  return result.status;
}

const LINK_ROWS = `
  SELECT l.id, l.exam_id AS "examId", l.token, l.results_sent_at AS "resultsSentAt", e.results_released AS "resultsReleased", l.failed_tries AS "failedTries", l.sent_at AS "sentAt", l.send_status AS "sendStatus", l.first_opened_at AS "firstOpenedAt",
         l.revoked_at AS "revokedAt", l.locked_until AS "lockedUntil", l.created_at AS "createdAt",
         s.id AS "studentId", s.name, s.email, s.reg_number AS "regNumber",
         COALESCE(es.attempt_status, 'not_started') AS "attemptStatus",
         es.id AS "examStudentId", e.status AS "examStatus",
         e.title AS "examTitle", e.opens_at AS "opensAt", e.closes_at AS "closesAt"
    FROM medqrown_cat_links l
    JOIN students s ON s.id = l.student_id
    JOIN exams e ON e.id = l.exam_id
    LEFT JOIN exam_students es ON es.exam_id = l.exam_id AND es.student_id = l.student_id`;

export function registerCatLinkRoutes(app: Express, requireAdmin: RequestHandler): void {
  // ── Admin ────────────────────────────────────────────────────────────────
  app.get("/api/admin/exams/:examId/cat-links", requireAdmin, async (req, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId < 1) return res.status(400).json({ message: "Invalid exam id" });
    const { rows } = await pool.query(`${LINK_ROWS} WHERE l.exam_id = $1 ORDER BY l.revoked_at NULLS FIRST, s.name`, [examId]);
    const origin = inviteOrigin(req);
    res.json(rows.map(({ token, failedTries: _f, examStudentId: _e, examStatus: _s, examTitle: _t, opensAt: _o, closesAt: _c, ...row }: any) =>
      ({ ...row, link: linkUrl(origin, token) })));
  });

  app.post("/api/admin/exams/:examId/cat-links/preview", requireAdmin, async (req, res) => {
    res.json(parseStudentLines(req.body?.text));
  });

  // Add students (and optionally email them straight away).
  app.post("/api/admin/exams/:examId/cat-links", requireAdmin, async (req: any, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId < 1) return res.status(400).json({ message: "Invalid exam id" });
    const { rows } = parseStudentLines(req.body?.text);
    const valid = rows.filter((row) => !row.error);
    if (!valid.length) return res.status(400).json({ message: "No valid student rows to add", rows });
    if (valid.length > MAX_ROWS) return res.status(400).json({ message: `Add at most ${MAX_ROWS} students at a time` });
    const seen = new Set<string>();
    for (const row of valid) {
      if (seen.has(row.email)) row.error = "Listed twice";
      seen.add(row.email);
    }
    // exam_students needs a password value; nobody can sign in with this one.
    const unusablePassword = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
    const client = await pool.connect();
    const added: number[] = [];
    try {
      await client.query("BEGIN");
      const exam = await client.query("SELECT id FROM exams WHERE id = $1 FOR UPDATE", [examId]);
      if (!exam.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Exam not found" });
      }
      for (const row of valid.filter((r) => !r.error)) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`email:${row.email}`]);
        const found = await client.query("SELECT id FROM students WHERE LOWER(email) = $1 ORDER BY id LIMIT 1", [row.email]);
        let studentId: number;
        if (found.rows[0]) {
          studentId = Number(found.rows[0].id);
          await client.query("UPDATE students SET reg_number = $2 WHERE id = $1", [studentId, row.regNumber]);
        } else {
          const created = await client.query(
            "INSERT INTO students (name, email, reg_number) VALUES ($1, $2, $3) RETURNING id",
            [row.name, row.email, row.regNumber],
          );
          studentId = Number(created.rows[0].id);
        }
        const roster = await client.query("SELECT id FROM exam_students WHERE exam_id = $1 AND student_id = $2", [examId, studentId]);
        if (!roster.rows[0]) {
          await client.query(
            `INSERT INTO exam_students (exam_id, student_id, password, attempt_status, reset_count, email_sent)
             VALUES ($1, $2, $3, 'not_started', 0, false)`,
            [examId, studentId, unusablePassword],
          );
        }
        const link = await client.query(
          `INSERT INTO medqrown_cat_links (exam_id, student_id, token, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (exam_id, student_id) DO UPDATE SET revoked_at = NULL, failed_tries = 0, locked_until = NULL
           RETURNING id`,
          [examId, studentId, newToken(), req.admin.id],
        );
        added.push(Number(link.rows[0].id));
      }
      await client.query(
        "INSERT INTO audit_logs (admin_id, action, details) VALUES ($1, $2, $3)",
        [req.admin.id, "cat_links_added", `Exam ${examId}: ${added.length} student(s) given CAT links`],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    let sent = 0;
    if (req.body?.send === true && added.length) {
      const origin = inviteOrigin(req);
      const { rows: links } = await pool.query(`${LINK_ROWS} WHERE l.id = ANY($1::int[])`, [added]);
      for (const link of links) if ((await sendLink(origin, link)) === "sent") sent++;
    }
    res.json({ added: added.length, sent, rows });
  });

  // Email (or re-email) links: the given ids, or everyone not yet sent.
  app.post("/api/admin/exams/:examId/cat-links/send", requireAdmin, async (req, res) => {
    const examId = Number(req.params.examId);
    const ids = Array.isArray(req.body?.linkIds) ? req.body.linkIds.map(Number).filter(Number.isInteger) : null;
    const { rows: links } = await pool.query(
      `${LINK_ROWS} WHERE l.exam_id = $1 AND l.revoked_at IS NULL
         AND ${ids ? "l.id = ANY($2::int[])" : "(l.sent_at IS NULL OR l.send_status = 'failed')"}`,
      ids ? [examId, ids] : [examId],
    );
    const origin = inviteOrigin(req);
    let sent = 0;
    let failed = 0;
    for (const link of links) {
      if ((await sendLink(origin, link)) === "sent") sent++;
      else failed++;
    }
    res.json({ sent, failed });
  });

  // Email "your results are ready": the same personal link, which now opens the results.
  app.post("/api/admin/exams/:examId/cat-links/results-email", requireAdmin, async (req, res) => {
    const examId = Number(req.params.examId);
    const ids = Array.isArray(req.body?.linkIds) ? req.body.linkIds.map(Number).filter(Number.isInteger) : null;
    const exam = await pool.query(`SELECT results_released AS released FROM exams WHERE id = $1`, [examId]);
    if (!exam.rows[0]) return res.status(404).json({ message: "Exam not found" });
    if (!exam.rows[0].released) {
      return res.status(409).json({ message: "Release this CAT's results first (Results tab), then email the links." });
    }
    const { rows: links } = await pool.query(
      `${LINK_ROWS} WHERE l.exam_id = $1 AND l.revoked_at IS NULL AND es.attempt_status = 'submitted'
         AND ${ids ? "l.id = ANY($2::int[])" : "l.results_sent_at IS NULL"}`,
      ids ? [examId, ids] : [examId],
    );
    const origin = inviteOrigin(req);
    let sent = 0;
    let failed = 0;
    for (const link of links) {
      const result = await sendLoggedEmail({
        to: link.email,
        templateKey: "cat_results_link",
        variables: { student_name: link.name.split(" ")[0] || link.name, exam_name: link.examTitle, access_link: linkUrl(origin, link.token) },
      });
      if (result.status === "sent") {
        sent++;
        await pool.query("UPDATE medqrown_cat_links SET results_sent_at = CURRENT_TIMESTAMP WHERE id = $1", [link.id]);
      } else failed++;
    }
    res.json({ sent, failed });
  });

  /**
   * Clear students from this CAT: their link, attempts, answers and marks for this exam are deleted
   * for good. A student who exists only because of CAT links (no portal account, class, membership
   * or other exam) is removed entirely; everyone else keeps their record.
   */
  app.post("/api/admin/exams/:examId/cat-links/clear", requireAdmin, async (req: any, res) => {
    const examId = Number(req.params.examId);
    const all = req.body?.all === true;
    const ids = Array.isArray(req.body?.linkIds) ? req.body.linkIds.map(Number).filter(Number.isInteger) : [];
    if (!Number.isInteger(examId) || examId < 1 || (!all && !ids.length)) {
      return res.status(400).json({ message: "Choose the students to clear" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: links } = await client.query(
        `SELECT id, student_id AS "studentId" FROM medqrown_cat_links
          WHERE exam_id = $1 ${all ? "" : "AND id = ANY($2::int[])"} FOR UPDATE`,
        all ? [examId] : [examId, ids],
      );
      const studentIds = links.map((link: any) => Number(link.studentId));
      await client.query("DELETE FROM exam_students WHERE exam_id = $1 AND student_id = ANY($2::int[])", [examId, studentIds]);
      await client.query("DELETE FROM medqrown_cat_links WHERE id = ANY($1::int[])", [links.map((link: any) => link.id)]);
      const { rows: orphans } = await client.query(
        `SELECT s.id FROM students s
          WHERE s.id = ANY($1::int[])
            AND NOT EXISTS (SELECT 1 FROM student_accounts x WHERE x.student_id = s.id)
            AND NOT EXISTS (SELECT 1 FROM medqrown_class_students x WHERE x.student_id = s.id)
            AND NOT EXISTS (SELECT 1 FROM medqrown_memberships x WHERE x.student_id = s.id)
            AND NOT EXISTS (SELECT 1 FROM exam_students x WHERE x.student_id = s.id)
            AND NOT EXISTS (SELECT 1 FROM medqrown_cat_links x WHERE x.student_id = s.id)`,
        [studentIds],
      );
      let studentsRemoved = 0;
      for (const orphan of orphans) {
        await client.query("SAVEPOINT clear_student");
        try {
          await client.query("DELETE FROM students WHERE id = $1", [orphan.id]);
          studentsRemoved++;
        } catch {
          // Something else still points at this student (e.g. a payment record): keep them.
          await client.query("ROLLBACK TO SAVEPOINT clear_student");
        }
        await client.query("RELEASE SAVEPOINT clear_student");
      }
      await client.query(
        "INSERT INTO audit_logs (admin_id, action, details) VALUES ($1, $2, $3)",
        [req.admin.id, "cat_links_cleared", `Exam ${examId}: cleared ${links.length} student(s) and their answers; ${studentsRemoved} record(s) removed entirely`],
      );
      await client.query("COMMIT");
      res.json({ cleared: links.length, studentsRemoved });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.patch("/api/admin/cat-links/:id", requireAdmin, async (req: any, res) => {
    const id = Number(req.params.id);
    const regNumber = typeof req.body?.regNumber === "string" ? req.body.regNumber.toUpperCase().replace(/\s+/g, "") : null;
    if (regNumber !== null && normalizeRegNumber(regNumber).length < 4) {
      return res.status(400).json({ message: "Enter the full registration number" });
    }
    const { rows } = await pool.query("SELECT student_id AS \"studentId\" FROM medqrown_cat_links WHERE id = $1", [id]);
    if (!rows[0]) return res.status(404).json({ message: "Link not found" });
    if (regNumber !== null) await pool.query("UPDATE students SET reg_number = $2 WHERE id = $1", [rows[0].studentId, regNumber]);
    if (req.body?.revoked === true) await pool.query("UPDATE medqrown_cat_links SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1", [id]);
    if (req.body?.revoked === false || req.body?.unlock === true) {
      await pool.query("UPDATE medqrown_cat_links SET revoked_at = NULL, failed_tries = 0, locked_until = NULL WHERE id = $1", [id]);
    }
    res.json({ ok: true });
  });

  // ── Student (no account needed) ───────────────────────────────────────────
  const findLink = async (token: unknown) => {
    if (typeof token !== "string" || token.length < 20 || token.length > 64) return null;
    const { rows } = await pool.query(`${LINK_ROWS} WHERE l.token = $1`, [token]);
    return rows[0] ?? null;
  };

  const linkState = (link: any) => {
    const now = Date.now();
    if (link.revokedAt) return "revoked";
    if (link.attemptStatus === "submitted") return "submitted";
    if (link.examStatus !== "active") return "unavailable";
    if (link.closesAt && new Date(link.closesAt).getTime() <= now && link.attemptStatus !== "in_progress") return "closed";
    if (!link.opensAt || new Date(link.opensAt).getTime() > now) return "not_open";
    return "open";
  };

  const publicView = (link: any) => ({
    examTitle: link.examTitle,
    opensAt: link.opensAt,
    closesAt: link.closesAt,
    state: linkState(link),
  });

  app.get("/api/cat-link/:token", async (req, res) => {
    const link = await findLink(req.params.token);
    if (!link) return res.status(404).json({ message: "This link isn't valid. Check you opened the full link from your email." });
    res.json(publicView(link));
  });

  app.post("/api/cat-link/:token/verify", async (req: any, res) => {
    const link = await findLink(req.params.token);
    if (!link) return res.status(404).json({ message: "This link isn't valid. Check you opened the full link from your email." });
    if (link.lockedUntil && new Date(link.lockedUntil).getTime() > Date.now()) {
      return res.status(429).json({ message: `Too many tries. Wait ${LOCK_MINUTES} minutes, or contact us if your registration number isn't being accepted.` });
    }
    const state = linkState(link);
    // "open" signs in to sit the CAT; "submitted" signs in to see the results.
    if (state !== "open" && state !== "submitted") {
      return res.status(409).json({ ...publicView(link), message: "This CAT isn't open on this link right now" });
    }
    const typed = normalizeRegNumber(req.body?.regNumber);
    if (!typed || !link.regNumber || typed !== normalizeRegNumber(link.regNumber)) {
      const tries = Number(link.failedTries) + 1;
      if (tries >= MAX_TRIES) {
        await pool.query(
          "UPDATE medqrown_cat_links SET failed_tries = 0, locked_until = CURRENT_TIMESTAMP + make_interval(mins => $2) WHERE id = $1",
          [link.id, LOCK_MINUTES],
        );
      } else {
        await pool.query("UPDATE medqrown_cat_links SET failed_tries = $2 WHERE id = $1", [link.id, tries]);
      }
      return res.status(401).json({ message: "That registration number doesn't match this link. Type it as it appears on your student ID." });
    }
    await pool.query(
      "UPDATE medqrown_cat_links SET failed_tries = 0, locked_until = NULL, first_opened_at = COALESCE(first_opened_at, CURRENT_TIMESTAMP) WHERE id = $1",
      [link.id],
    );
    // An exam-only session: the exam routes run on examStudentId; requireStudent refuses it (catLinkId).
    req.session.regenerate((error: any) => {
      if (error) return res.status(500).json({ message: "Couldn't start your session. Please try again." });
      req.session.examStudentId = link.examStudentId;
      req.session.studentExamId = link.examId;
      req.session.catLinkId = link.id;
      req.session.save(() => res.json({ ok: true, examId: link.examId, attemptStatus: link.attemptStatus }));
    });
  });

  // What the student sees after submitting (the link's "done" page).
  app.get("/api/cat-link-session", async (req: any, res) => {
    const linkId = req.session?.catLinkId;
    if (!linkId) return res.status(401).json({ message: "Open your CAT link again to continue" });
    const { rows } = await pool.query(`${LINK_ROWS} WHERE l.id = $1`, [linkId]);
    if (!rows[0]) return res.status(401).json({ message: "Open your CAT link again to continue" });
    res.json({ examId: rows[0].examId, examTitle: rows[0].examTitle, attemptStatus: rows[0].attemptStatus, name: rows[0].name });
  });
}

