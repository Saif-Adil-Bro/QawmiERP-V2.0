import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileSuccess,
} from "@/lib/mobile-api";
import { enrichMadrasaLogo } from "@/lib/madrasa-logo";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  // The userRow join reads only madrasas.logo_url (column); the logo
  // usually lives in metadata, so resolve column -> meta -> website
  // config for this tenant only. Done here, not in
  // authenticateMobileRequest, so ordinary mobile routes pay nothing.
  const joinedMadrasa = Array.isArray(auth.ctx.userRow?.madrasas)
    ? auth.ctx.userRow.madrasas[0]
    : auth.ctx.userRow?.madrasas;
  const madrasa = await enrichMadrasaLogo(
    auth.adminClient,
    auth.ctx.madrasaId,
    joinedMadrasa,
  ).catch(() => joinedMadrasa || null);

  return mobileSuccess(
    {
      user: {
        id: auth.ctx.userId,
        email: auth.ctx.email,
        full_name:
          auth.ctx.userRow?.full_name ||
          auth.ctx.user?.user_metadata?.full_name ||
          "",
        phone:
          auth.ctx.userRow?.phone || auth.ctx.user?.user_metadata?.phone || null,
        role: auth.ctx.role,
        roles: auth.ctx.roles,
        permissions: auth.ctx.permissions,
        is_portal_user: auth.ctx.isPortalUser,
        madrasa_id: auth.ctx.madrasaId,
      },
      madrasa: madrasa || null,
    },
    "Authenticated",
    undefined,
    200,
    req
  );
}
