import { useEffect, useRef } from 'react';
import { useChatStore } from '../state/chat-store';
import { useFreebuffSessionStore } from '../state/freebuff-session-store';
import { emit } from './emitter';

export interface LifecycleWireOpts {
  cwd: () => string | undefined;
  chatSurfaceActive: () => boolean;
}

/**
 * Minimal, vendor-neutral, in-process lifecycle wiring derived only from
 * observable store state (chat-store + freebuff-session-store). It does NOT
 * touch use-message-queue.ts internals and does NOT add any pre-renderer
 * signal handler. Any event whose turn id lives in the send/queue layer is
 * left unemitted and listed as a parity gap below.
 *
 * parity gaps (honest, not emitted here):
 *   prompt_accepted, turn_started, turn_blocked, turn_resumed, turn_completed
 *   - the turn id lives in the send/queue layer (use-message-queue.ts and the
 *     send machinery), which we must not touch. We cannot derive a truthful
 *     turn id from store state alone, so we leave these unemitted.
 */

export function installLifecycleWire(opts: LifecycleWireOpts = { cwd: () => undefined, chatSurfaceActive: () => false }): void {
  const chatStore = useChatStore();
  const sessionStore = useFreebuffSessionStore();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const firstSessionId = useRef<string | undefined>();
  const prevSessionStatus = useRef<string | undefined>();
  const sessionReadyEmittedFor = useRef<string | undefined>();
  const prevCoarseState = useRef<string | undefined>();

  const currentCoarseState = (status?: string, sessionId?: string): string | undefined => {
    const s = sessionStore.getState();
    if (typeof s === 'object' && s !== null && 'blocked' in s && s.blocked === true) {
      return 'blocked';
    }
    if (!sessionId) return undefined;
    if (status === 'active') return 'working';
    return 'idle';
  };

  const handleSessionStatus = (status?: string, sessionId?: string) => {
    if (!firstSessionId.current && sessionId) {
      firstSessionId.current = sessionId;
      emit({ type: 'session_started', sessionId: sessionId, cwd: optsRef.current.cwd() ?? undefined });
    }
    if (prevSessionStatus.current !== undefined && prevSessionStatus.current === 'active' && status !== 'active') {
      emit({ type: 'session_ended', sessionId: sessionId || '', reason: status ? `status: ${status}` : undefined });
    }
    prevSessionStatus.current = status;

    const next = currentCoarseState(status, sessionId);
    const prev = prevCoarseState.current;
    if (prev !== undefined && prev !== next && next !== undefined) {
      emit({ type: 'state_changed', state: next as 'idle' | 'working' | 'blocked' });
    }
    prevCoarseState.current = next;
  };

  const emitSessionReady = () => {
    const currentSessionId = chatStore.getState().chatSessionId;
    if (!currentSessionId) return;
    if (optsRef.current.chatSurfaceActive() && !sessionReadyEmittedFor.current) {
      emit({ type: 'session_ready', sessionId: currentSessionId });
      sessionReadyEmittedFor.current = currentSessionId;
    }
    if (!optsRef.current.chatSurfaceActive() && sessionReadyEmittedFor.current === currentSessionId) {
      sessionReadyEmittedFor.current = undefined;
    }
  };

  const handleChatSessionId = (sessionId: string | undefined) => {
    const status = sessionStore.getState()?.status;
    handleSessionStatus(status, sessionId);
  };

  useEffect(() => {
    const s = sessionStore.getState();
    const c = chatStore.getState();
    const sid = c?.chatSessionId;
    handleSessionStatus(s?.status, sid);
    emitSessionReady();

    const unsubSession = sessionStore.subscribe(handleSessionStatus);
    const unsubChat = chatStore.subscribe((state) => {
      handleChatSessionId(state?.chatSessionId);
    });

    return () => {
      unsubSession();
      unsubChat();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStore, chatStore, optsRef.current.chatSurfaceActive()]);

  // session_ready: once per session, when the chat surface first becomes
  // active after session_started. This runs on the render pulse because
  // chatSurfaceActive is a render-derived boolean; it is not a pre-renderer
  // signal handler and does not touch use-message-queue internals.
  useEffect(() => {
    emitSessionReady();
  }, [optsRef.current.chatSurfaceActive()]);
}
