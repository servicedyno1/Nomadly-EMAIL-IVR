import { Link } from 'react-router-dom';
import { SignIn, SignUp } from '@clerk/react';
import ClerkAuthProvider from '../components/auth/ClerkAuthProvider';
import { pp } from './paths';
import './portfolio.css';

export default function PortfolioAuth({ mode }) {
  const after = pp('/owner');
  return (
    <div className="pf pf-auth" data-testid="pf-auth-page">
      <Link to={pp('/')} className="pf-auth__back" data-testid="pf-auth-back-link">← Back to the site</Link>
      <p className="pf-eyebrow">Owner area</p>
      <ClerkAuthProvider>
        {mode === 'sign-up'
          ? <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" fallbackRedirectUrl={after} />
          : <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" withSignUp fallbackRedirectUrl={after} />}
      </ClerkAuthProvider>
    </div>
  );
}
