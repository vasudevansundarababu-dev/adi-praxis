import { NextResponse, type NextRequest } from 'next/server';

export async function middleware(request: NextRequest) {
  if (process.env.CONSOLE_AUTH_MODE !== 'oidc') return NextResponse.next();

  const session = request.cookies.get('praxis_console_oidc');
  if (session) {
    const origin = process.env.API_BASE_URL ?? 'http://localhost:4000';
    const response = await fetch(new URL('/api/v1/auth/me', origin), {
      headers: { cookie: `praxis_console_oidc=${session.value}` },
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.ok) return NextResponse.next();
  }
  // Next can expose its internal localhost URL in middleware. Keep the browser on the registered origin.
  const consoleOrigin = process.env.OIDC_CONSOLE_ORIGIN ?? 'http://authoring.localhost:19102';
  return NextResponse.redirect(new URL('/login', consoleOrigin));
}

// The public partner sign-in and portal have their own session, independent of the console.
export const config = {
  matcher: ['/((?!api/|_next/|login(?:/|$)|partner(?:/|$)|template-instructions/|favicon.ico).*)'],
};
