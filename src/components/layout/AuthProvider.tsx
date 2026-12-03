'use client';

import { SessionProvider, useSession, signOut as nextAuthSignOut } from 'next-auth/react';
import { createContext, useContext, useEffect } from 'react';
import type { User } from 'next-auth';
import { useRouter } from 'next/navigation';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  signOut: () => Promise<void>;
  updateTheme: (theme: 'dark' | 'light') => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signOut: async () => {},
  updateTheme: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

function AuthProviderInner({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();

  // Apply theme from DB on session load — syncs across devices
  useEffect(() => {
    if (status !== 'authenticated') return;
    const serverTheme = (session?.user as any)?.theme as string | undefined;
    if (!serverTheme) return;
    const current = localStorage.getItem('theme');
    if (current !== serverTheme) {
      localStorage.setItem('theme', serverTheme);
      document.documentElement.classList.toggle('dark', serverTheme === 'dark');
    }
  }, [status, session]);

  const handleSignOut = async () => {
    await nextAuthSignOut();
    router.push('/login');
  };

  const updateTheme = async (theme: 'dark' | 'light') => {
    // Apply immediately
    localStorage.setItem('theme', theme);
    document.documentElement.classList.toggle('dark', theme === 'dark');
    // Persist to DB (fire and forget — UI already updated)
    await fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        loading: status === 'loading',
        signOut: handleSignOut,
        updateTheme,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <AuthProviderInner>{children}</AuthProviderInner>
    </SessionProvider>
  );
}
