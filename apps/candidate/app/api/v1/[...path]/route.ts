import { proxyApi } from '@praxis/shared/api-proxy';
import { candidateRouteAllowed } from '@praxis/shared/candidate-api-routes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// D-088: the SME app forwards only the API's SME and public routes; anything else is refused here with 404.
const handle = (request: Request) => proxyApi(request, process.env.API_BASE_URL ?? 'http://localhost:4000', fetch, { allow: candidateRouteAllowed });
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS, handle as HEAD };
