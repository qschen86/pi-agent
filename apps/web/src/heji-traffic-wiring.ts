type Notice = { id: string; title: string; body: string; url: string };
export function pushHejiTraffic(notice: Notice, channels: {
  web?: { remind(input: Notice & { at: number; expires: number }): void };
  native?: { enqueueReminder(input: { eventId: string; title: string; body: string; route: string; at: number; expiresAt: number }): void };
}, at = Date.now()): void {
  let failure: unknown;
  try { channels.web?.remind({ ...notice, at, expires: at + 12 * 3600_000 }); } catch (error) { failure = error; }
  try { channels.native?.enqueueReminder({ eventId: notice.id, title: notice.title, body: notice.body, route: notice.url.replace(/^\//, ''), at, expiresAt: at + 15 * 60_000 }); } catch (error) { failure ??= error; }
  if (failure) throw failure;
}
