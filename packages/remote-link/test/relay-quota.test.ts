import { afterEach, expect, it, vi } from 'vitest';
import { RelayWebSocketLink } from '../src/relay-client.js';

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 1;
  binaryType = '';
  constructor(readonly url: string) { super(); FakeSocket.sockets.push(this); }
  send() {}
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), {code,reason}));
  }
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();FakeSocket.sockets=[];});

it.each(['daily_quota_exceeded','rate_limited'])('does not switch relays to evade %s and retries the same service after cooldown', async reason => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-20T23:59:59Z'));
  vi.stubGlobal('WebSocket',FakeSocket);
  const quota=vi.fn();
  const link=new RelayWebSocketLink({relayUrl:'wss://preferred.example',fallbackRelayUrl:'wss://fallback.example',roomSeed:new Uint8Array(32).fill(5),role:'client',onQuotaExceeded:quota});
  try {
    FakeSocket.sockets[0]!.close(4029,reason);
    const cooldown=reason==='rate_limited'?10_000:15*60_000;
    await vi.advanceTimersByTimeAsync(cooldown-1);
    expect(link.effectiveRelayUrl).toBe('wss://preferred.example');
    expect(FakeSocket.sockets).toHaveLength(1);
    expect(quota).toHaveBeenCalledTimes(reason==='rate_limited'?0:1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.sockets).toHaveLength(2);
    const next=FakeSocket.sockets[1]!;
    expect(new URL(next.url).origin).toBe('wss://preferred.example');
    expect(new URL(next.url).searchParams.get('period')).not.toBe(new URL(FakeSocket.sockets[0]!.url).searchParams.get('period'));
    next.dispatchEvent(new Event('open'));
    next.dispatchEvent(Object.assign(new Event('message'),{data:'heji:online'}));
    expect(link.connectionState).toBe('peer_online');
    link.close();
    await vi.advanceTimersByTimeAsync(cooldown);
    expect(FakeSocket.sockets).toHaveLength(2);
  } finally {link.close();}
});
