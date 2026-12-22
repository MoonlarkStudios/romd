import { Alert, Button, Loader } from '@mantine/core';
import romdLockup from '@romd/foundation/brand/romd-lockup-horizontal.svg';
import romdLockupDark from '@romd/foundation/brand/romd-lockup-horizontal-dark.svg';
import { useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { rememberedReturnPath } from '../auth/returnPath';
import { usePortalGamepad } from '../components/player/useMenuGamepad';
import { useAuth } from '../contexts/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function Login() {
  const { login, isAuthenticated, isLoading } = useAuth();
  const location = useLocation();
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [redirectError, setRedirectError] = useState<string | null>(null);
  const state = location.state as {
    error?: string;
    from?: string;
  } | null;
  const error = redirectError ?? state?.error ?? null;
  const returnTo = state?.from ?? rememberedReturnPath() ?? '/';
  useDocumentTitle('Sign in');
  const submit = useRef<HTMLButtonElement>(null);
  const [usingPad, setUsingPad] = useState(false);
  usePortalGamepad(
    !isLoading && !isAuthenticated && !isRedirecting,
    (input) => {
      if (input === 'back') return setUsingPad(false);
      if (input === 'select' && document.activeElement === submit.current && usingPad) {
        submit.current?.click();
      } else {
        setUsingPad(true);
        submit.current?.focus();
      }
    },
    () => setUsingPad(false),
  );

  if (isLoading) {
    return (
      <main
        className="romd-auth-shell"
        aria-label="Checking sign-in"
      >
        <Loader
          size="lg"
          color="mint"
        />
      </main>
    );
  }

  if (isAuthenticated) {
    return (
      <Navigate
        to={returnTo}
        replace
      />
    );
  }

  const handleSignIn = async () => {
    setIsRedirecting(true);
    setRedirectError(null);
    try {
      await login(returnTo);
    } catch {
      setIsRedirecting(false);
      setRedirectError('The sign-in service could not be reached. Try again.');
    }
  };

  return (
    <main className="romd-auth-shell">
      <section
        className="romd-auth-card"
        aria-label="Sign in"
      >
        <h1
          className="romd-auth-brand"
          aria-label="ROMD"
        >
          <img
            className="romd-auth-brand-light"
            src={romdLockup}
            alt=""
          />
          <img
            className="romd-auth-brand-dark"
            src={romdLockupDark}
            alt=""
          />
        </h1>
        {error && (
          <Alert
            color="red"
            role="alert"
          >
            {error}
          </Alert>
        )}
        <Button
          ref={submit}
          onBlur={() => setUsingPad(false)}
          className="romd-auth-submit"
          style={
            usingPad
              ? {
                  boxShadow: 'var(--romd-focus-ring)',
                }
              : undefined
          }
          loading={isRedirecting}
          onClick={handleSignIn}
        >
          Sign in
        </Button>
      </section>
    </main>
  );
}
