import { useCallback, useEffect, useRef } from 'react';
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

  // session_ready: emit once per session when the chat surface first becomes
  // active after session_started (surface active && session present).
  const sessionReadyEmittedFor = useRef<string | undefined>();

  // coarse state_changed: derive idle/working/blocked from the stores we
  // already observe. We use the freebuff session's blocked flag where present,
  // and fall back to session-active/inactive for a coarse working/idle split
  // when the session store carries no explicit blocked flag. We do NOT read
  // use-message-queue internals. The coarse state we emit is a best-effort
  // interpretation of observable store state only.
  const prevCoarseState = useRef<string | undefined>();

  const currentCoarseState = (status?: string, sessionId?: string): string | undefined => {
    // If the session store exposes an explicit blocked flag, prefer it.
    const s = sessionStore.getState();
    if (s && typeof s === 'object' && 'blocked' in s && s.blocked === true) {
      return 'blocked';
    }
    if (!sessionId) return undefined;
    // Coarse: active session == working; no active session == idle.
    if (status === 'active') return 'working';
    return 'idle';
  };

  // session_ready is driven by channel-active changes, not by store status.
  const handleSessionReadyActive = useCallback((active: boolean) => {
    const currentSessionId = chatStore.getState().chatSessionId;
    if (!currentSessionId) return;
    if (active && !sessionReadyEmittedFor.current) {
      emit({ type: 'session_ready', sessionId: currentSessionId });
      sessionReadyEmittedFor.current = currentSessionId;
    }
    if (!active && sessionReadyEmittedFor.current === currentSessionId) {
      // surface going inactive resets the ready flag so it can fire again.
      sessionReadyEmittedFor.current = undefined;
    }
  }, []);

  const emitIfStateChanged = (next?: string) => {
    const prev = prevCoarseState.current;
    if (prev !== undefined && prev !== next && next !== undefined) {
      emit({ type: 'state_changed', state: next as 'idle' | 'working' | 'blocked' });
    }
    prevCoarseState.current = next;
  };

  const handleSessionStatus = useCallback((status?: string) => {
    const currentSessionId = chatStore.getState().chatSessionId;
    if (!firstSessionId.current && currentSessionId) {
      firstSessionId.current = currentSessionId;
      emit({ type: 'session_started', sessionId: currentSessionId, cwd: optsRef.current.cwd() ?? undefined });
    }
    if (prevSessionStatus.current !== undefined && prevSessionStatus.current === 'active' && status !== 'active') {
      emit({ type: 'session_ended', sessionId: currentSessionId || '', reason: status ? `status: ${status}` : undefined });
    }
    prevSessionStatus.current = status;

    // session_ready: once per session, when surface becomes active.
    if (currentSessionId) {
      if (optsRef.current.chatSurfaceActive() && !sessionReadyEmittedFor.current) {
        emit({ type: 'session_ready', sessionId: currentSessionId });
        sessionReadyEmittedFor.current = currentSessionId;
      }
      if (!optsRef.current.chatSurfaceActive() && sessionReadyEmittedFor.current === currentSessionId) {
        // surface going inactive resets the ready flag so it can fire again
        // next time the surface becomes active for the same session.
        sessionReadyEmittedFor.current = undefined;
      }
    }

    // state_changed: coarse idle/working/blocked.
    const next = currentCoarseState(status, currentSessionId);
    emitIfStateChanged(next);
  }, [optsRef]);

  const handleChatSessionId = useCallback((sessionId: string | undefined) => {
    const currentSessionId = chatStore.getState().chatSessionId;
    const status = sessionStore.getState()?.status;
    if (!firstSessionId.current && currentSessionId) {
      firstSessionId.current = currentSessionId;
      emit({ type: 'session_started', sessionId: currentSessionId, cwd: optsRef.current.cwd() ?? undefined });
    }
    handleSessionStatus(status);
  }, [handleSessionStatus]);

  // session_ready: once per session, when the chat surface first becomes
  // active after session_started. This runs on the render pulse because
  // chatSurfaceActive is a render-derived boolean; it is not a pre-renderer
  // signal handler and does not touch use-message-queue internals.
  useEffect(() => {
    handleSessionReadyActive(optsRef.current.chatSurfaceActive());
  }, [optsRef.current.chatSurfaceActive()]);

  useEffect(() => {
    const unsubSession = sessionStore.subscribe((state) => {
      handleSessionStatus(state?.status);
    });
    const unsubChat = chatStore.subscribe((state) => {
      handleChatSessionId(state?.chatSessionId);
    });

    // Emit an initial state snapshot so observers see a baseline even before
    // any status transition. Keep it coarse and honest: if we have no session,
    // idle; otherwise whatever the current status says. We do this once on
    // install, not as a pre-renderer signal handler.
    {
      const s = sessionStore.getState();
      const c = chatStore.getState();
      const sid = c?.chatSessionId;
      const status = s?.status;
      const next = currentCoarseState(status, sid);
      if (next !== undefined) emitIfStateChanged(next);
    }

    return () => {
      unsubSession();
      unsubChat();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStore, chatStore]);
}
