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
 */
export function installLifecycleWire(opts: LifecycleWireOpts = { cwd: () => undefined, chatSurfaceActive: () => false }): void {
  const chatStore = useChatStore();
  const sessionStore = useFreebuffSessionStore();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const firstSessionId = useRef<string | undefined>();
  const prevSessionStatus = useRef<string | undefined>();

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
  }, []);

  const handleChatSessionId = useCallback((sessionId: string | undefined) => {
    const currentSessionId = chatStore.getState().chatSessionId;
    const status = sessionStore.getState()?.status;
    if (!firstSessionId.current && currentSessionId) {
      firstSessionId.current = currentSessionId;
      emit({ type: 'session_started', sessionId: currentSessionId, cwd: optsRef.current.cwd() ?? undefined });
    }
    handleSessionStatus(status);
  }, [handleSessionStatus]);

  useEffect(() => {
    const unsubSession = sessionStore.subscribe((state) => {
      handleSessionStatus(state?.status);
    });
    const unsubChat = chatStore.subscribe((state) => {
      handleChatSessionId(state?.chatSessionId);
    });

    return () => {
      unsubSession();
      unsubChat();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStore, chatStore]);
}
