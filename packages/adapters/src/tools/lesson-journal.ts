/** A short lesson is written into a skill only with evidence from a checked result. */
export function appendLesson(
  body: string,
  lesson: string,
  evidence: string,
  at: Date = new Date(),
): string {
  const clean = lesson.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!clean) return body;
  const proof = evidence.replace(/\s+/g, " ").trim().slice(0, 200);
  const line = `- ${at.toISOString().slice(0, 10)} lesson: ${clean} (evidence: ${proof})`;
  return body ? `${body.trimEnd()}\n${line}\n` : `${line}\n`;
}
