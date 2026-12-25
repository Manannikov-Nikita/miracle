import type { FastifyReply } from "fastify";

// Keep user-entered text intact after JSON decoding, without emitting literal markup.
export function sendSettingsJson(reply: FastifyReply, value: object) {
  const payload = JSON.stringify(value).replaceAll("<", "\\u003c");
  return reply.type("application/json; charset=utf-8").send(payload);
}
