// An error whose message is written for the agent and the user. Any other
// error is reported without its text, which goes to stderr only.
export class UserError extends Error {}

export function redact(text, secrets) {
  return secrets.filter(Boolean).reduce((value, secret) => value.split(secret).join('[redacted]'), String(text));
}
