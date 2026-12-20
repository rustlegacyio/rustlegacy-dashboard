import { NextResponse, type NextRequest } from 'next/server';
import { isOpenPath, ROLE_HEADER, roleOf, viewerMay } from '@/lib/auth/role';

/**
 * The one door: every page and API call gets its role here, from the signed Access token. A viewer only reads the pages
 * VIEWER_PAGES lists; every write and every other page answers 403. Pages read the role from ROLE_HEADER, set only here.
 */
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const headers = new Headers(req.headers);
  headers.delete(ROLE_HEADER);
  if (isOpenPath(path)) return NextResponse.next({ request: { headers } });
  const role = await roleOf(req.headers.get('cf-access-jwt-assertion'), {
    ACCESS_TEAM: process.env.ACCESS_TEAM, ACCESS_AUD: process.env.ACCESS_AUD, DASHBOARD_ADMINS: process.env.DASHBOARD_ADMINS,
  });
  if (!role) return new NextResponse('Sign in through Cloudflare Access.', { status: 401 });
  if (role === 'viewer' && !viewerMay(req.method, path)) return new NextResponse('Read-only access: not allowed.', { status: 403 });
  headers.set(ROLE_HEADER, role);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // static files (public/, build output) carry no data; everything else goes through the door
  matcher: ['/((?!_next/static|_next/image|favicon.ico|map/island.png).*)'],
};
