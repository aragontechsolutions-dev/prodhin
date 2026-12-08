import { useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { markSessionExpired } from '../lib/sessionNotice';
import { isSignedOut, setSignedOut } from '../lib/sessionGuard';
import type { Profile } from '../types';

const PROFILE_CACHE_KEY = 'prodhin-profile';

/** Borra la sesión local sin red y frena el refresco automático del token. */
async function killLocalSession() {
  try { supabase.auth.stopAutoRefresh(); } catch { /* noop */ }
  try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* noop */ }
  try { await AsyncStorage.removeItem(PROFILE_CACHE_KEY); } catch { /* noop */ }
}

export function useAuth() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!alive) return;
      if (session?.user && await isSignedOut()) {
        // Sesión que quedó guardada después de un logout (carrera con el
        // refresco del token): no se usa.
        console.log('[auth] getSession: sesión guardada tras logout → se descarta');
        await killLocalSession();
        if (alive) { setProfile(null); setLoading(false); }
        return;
      }
      if (session?.user) fetchProfile(session.user.id);
      else setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      console.log('[auth] evento', event, session?.user ? `usuario ${session.user.id.slice(0, 8)}` : 'sin sesión');
      if (session?.user) {
        const userId = session.user.id;
        void (async () => {
          if (await isSignedOut()) {
            console.log('[auth] sesión revivida después del logout (', event, ') → se descarta');
            // Fuera del callback de Supabase para no trabar su lock interno.
            setTimeout(() => { void killLocalSession(); }, 0);
            if (alive) { setProfile(null); setLoading(false); }
            return;
          }
          fetchProfile(userId);
        })();
      } else if (alive) {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => { alive = false; subscription.unsubscribe(); };
  }, []);

  async function fetchProfile(userId: string) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, full_name, role, is_active, must_change_password')
      .eq('id', userId)
      .maybeSingle();

    // Si mientras se cargaba el perfil se cerró la sesión (p. ej. por
    // inactividad), descartar el resultado: si no, el perfil "revive" y la
    // app vuelve a entrar sola.
    if (await isSignedOut()) {
      console.log('[auth] perfil llegó después del logout → se descarta');
      setProfile(null);
      setLoading(false);
      return;
    }

    if (error) {
      // Sin conexión / error transitorio: NO cerramos la sesión. Usamos el
      // último perfil cacheado para que el chofer siga teniendo perfil offline
      // (si no, quedaba en null y no se podían registrar entregas offline).
      try {
        const cached = await AsyncStorage.getItem(PROFILE_CACHE_KEY);
        if (cached) setProfile(JSON.parse(cached) as Profile);
      } catch { /* noop */ }
      setLoading(false);
      return;
    }

    if (!data || !data.is_active) {
      // No hay perfil (usuario borrado, p. ej. tras un reset) o está inactivo:
      // la sesión guardada ya no es válida → avisar, limpiarla y volver al login.
      markSessionExpired();
      await killLocalSession();
      setProfile(null);
      setLoading(false);
      return;
    }

    setProfile(data);
    try { await AsyncStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(data)); } catch { /* noop */ }
    setLoading(false);
  }

  async function signIn(email: string, password: string) {
    // Login explícito: a partir de acá las sesiones nuevas son válidas.
    await setSignedOut(false);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    try { supabase.auth.startAutoRefresh(); } catch { /* noop */ }
  }

  async function signOut() {
    console.log('[auth] signOut');
    // Primero la marca: cualquier refresco/perfil que llegue después se ignora.
    await setSignedOut(true);
    // scope 'local' borra la sesión guardada aunque no haya red, así no se
    // restaura sola al volver al login (evita el "auto-login" tras logout).
    await killLocalSession();
    setProfile(null);
  }

  return { profile, setProfile, loading, signIn, signOut };
}
