import { useCallback, useEffect, useRef } from 'react';
import { useChatStore } from '../state/chat-store';
import { useFreebuffSessionStore } from '../state/freebuff-session-store';
import { installLifecycleWire as _installLifecycleWire } from './wire';

export function installLifecycleWire(
  opts: { cwd: () => string | undefined; chatSurfaceActive: () => boolean } = { cwd: () => undefined, chatSurfaceActive: () => false }
): void {
  return _installLifecycleWire(opts);
}

export function useLifecycleWire(opts: Parameters<typeof installLifecycleWire>[0]): void {
  const chatStore = useChatStore();
  const sessionStore = useFreebuffSessionStore();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    installLifecycleWire({
      cwd: () => optsRef.current.cwd(),
      chatSurfaceActive: () => optsRef.current.chatSurfaceActive(),
    });
  }, [chatStore, sessionStore]);
}
