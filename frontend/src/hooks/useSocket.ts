import { useEffect, useMemo } from 'react';
import { io, Socket } from 'socket.io-client';

const getSocketUrl = (): string => {
  const isNativeShell = window.location.origin.startsWith('file:') || window.location.origin.startsWith('capacitor:');
  const defaultUrl = isNativeShell ? 'http://localhost:5000' : window.location.origin;
  const baseUrl = localStorage.getItem('pos_backend_url') || defaultUrl;
  return baseUrl;
};

// Singleton socket instance — satu koneksi untuk seluruh aplikasi dengan sinkronisasi token dinamis
let socket: Socket | null = null;
let currentAuthToken: string | undefined = undefined;

const getSocket = (): Socket => {
  const latestToken = localStorage.getItem('pos_token') || undefined;
  if (!socket) {
    const url = getSocketUrl();
    currentAuthToken = latestToken;
    socket = io(url, {
      reconnectionAttempts: 5,
      reconnectionDelay: 2000,
      transports: ['websocket', 'polling'],
      auth: {
        token: latestToken
      }
    });
  } else if (latestToken !== currentAuthToken) {
    // Token berubah (misal login baru atau refresh token) -> sambungkan ulang dengan token terbaru!
    reconnectSocket(latestToken);
  }
  return socket;
};

/**
 * Putus dan sambungkan ulang Socket.IO dengan Bearer token terbaru
 * agar tidak pernah terjebak di room 'unauthenticated' atau tenant lama.
 */
export const reconnectSocket = (newToken?: string | null): void => {
  const resolved = newToken !== undefined ? (newToken || undefined) : (localStorage.getItem('pos_token') || undefined);
  currentAuthToken = resolved;
  if (!socket) {
    getSocket();
    return;
  }
  socket.auth = { token: resolved };
  if (socket.connected) {
    socket.disconnect();
  }
  socket.connect();
};

/**
 * Putuskan Socket.IO secara bersih saat logout agar tidak menerima event tenant lama.
 */
export const disconnectSocket = (): void => {
  currentAuthToken = undefined;
  if (socket) {
    socket.auth = { token: undefined };
    try {
      socket.disconnect();
    } catch (_) {}
  }
};

export const useSocket = () => {
  const sock = useMemo(() => getSocket(), []);

  useEffect(() => {
    const onConnect = () => console.log('[Socket.IO] Connected:', sock.id);
    const onConnectError = (err: Error) => console.warn('[Socket.IO] Connection error:', err.message);
    const onDisconnect = (reason: string) => console.log('[Socket.IO] Disconnected:', reason);

    sock.on('connect', onConnect);
    sock.on('connect_error', onConnectError);
    sock.on('disconnect', onDisconnect);

    return () => {
      sock.off('connect', onConnect);
      sock.off('connect_error', onConnectError);
      sock.off('disconnect', onDisconnect);
    };
  }, [sock]);

  return sock;
};

export default useSocket;
