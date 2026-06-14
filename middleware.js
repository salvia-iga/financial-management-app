/* Vercel Edge Middleware — Basic認証 (Hobbyプランで動作)
   Vercelダッシュボード > Settings > Environment Variables に
   BASIC_AUTH_USER と BASIC_AUTH_PASS を設定すると有効になる。
   未設定の間は素通し(ローカル開発を阻害しないため)。 */

export const config = { matcher: "/(.*)" };

export default function middleware(req) {
  const user = process.env.BASIC_AUTH_USER;
  const pass = process.env.BASIC_AUTH_PASS;
  if (!user || !pass) return; // 環境変数未設定なら認証なし

  const auth = req.headers.get("authorization");
  if (auth && auth.startsWith("Basic ")) {
    try {
      const [u, p] = atob(auth.slice(6)).split(":");
      if (u === user && p === pass) return; // 認証OK → そのまま配信
    } catch (e) { /* 不正なヘッダは401へ */ }
  }
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="tenbagger"' },
  });
}
