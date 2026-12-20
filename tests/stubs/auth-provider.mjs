let user = null;

export function signInAs(next) {
  user = next;
}

export const useAuth = () => ({ user, session: null, loading: false });
