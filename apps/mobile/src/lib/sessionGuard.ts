import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Marca de "el usuario cerró sesión" (a mano o por inactividad).
 *
 * Problema que evita: al volver la app al primer plano después de 20-30 min,
 * se disparan A LA VEZ el cierre por inactividad y el refresco automático del
 * token de Supabase. Si el refresco termina después del cierre, vuelve a
 * guardar una sesión válida (TOKEN_REFRESHED) y la app "se loguea sola"
 * al llegar al login. Lo mismo con una carga de perfil que estaba en curso.
 *
 * Mientras esta marca esté puesta, cualquier sesión que aparezca y que NO
 * venga de un login explícito (signIn) se descarta. signIn la limpia.
 */

const KEY = 'prodhin-signed-out';
let flag: boolean | null = null; // null = todavía no leído del disco

export async function isSignedOut(): Promise<boolean> {
  if (flag === null) {
    try { flag = (await AsyncStorage.getItem(KEY)) === '1'; } catch { flag = false; }
  }
  return flag;
}

export async function setSignedOut(v: boolean): Promise<void> {
  flag = v;
  try {
    if (v) await AsyncStorage.setItem(KEY, '1');
    else await AsyncStorage.removeItem(KEY);
  } catch { /* noop */ }
}
