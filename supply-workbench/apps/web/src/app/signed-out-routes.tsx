import type { ReactElement } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { followUpFeishuReturn } from '../features/follow-up/line-list/follow-up-login.js';
import { LoginPage } from '../pages/login/LoginPage.js';

export function SignedOutRoutes(): ReactElement {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage feishuReturn={followUpFeishuReturn} />} />
      <Route path="*" element={<SignInRequired />} />
    </Routes>
  );
}

function SignInRequired() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to="/login" replace state={{ returnTo: pathname + search + hash }} />;
}
