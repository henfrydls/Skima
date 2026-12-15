import { useAuth } from '../../contexts/AuthContext';
import LoginModal from '../auth/LoginModal';

/**
 * SessionExpiredModal - shown when a request is refused with 401 (the session
 * expired, or the admin password changed).
 *
 * Signs the admin in where they are: nothing is reloaded, and the request that was
 * refused is sent again with the new token (see authFetch), so an evaluation or
 * other edit being saved is not lost. Closing it cancels that request.
 */
export default function SessionExpiredModal() {
  const { sessionExpired, login, cancelSignIn } = useAuth();

  return (
    <LoginModal
      isOpen={sessionExpired}
      onClose={cancelSignIn}
      onSuccess={login}
      title="Session expired"
      subtitle="Sign in again to save your changes"
      layer="z-[200]"
    />
  );
}
