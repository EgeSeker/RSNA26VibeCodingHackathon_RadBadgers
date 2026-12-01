/**
 * GET /api/fhir/metadata: the CapabilityStatement of the read-only FHIR R4 export (P2-19).
 * Always dynamic: it describes the live server, never a build-time snapshot.
 */
import { fhirBase, fhirParams, fhirResponse, liveState, readOnly, safely } from '@/server/fhir/http';
import { capabilities } from '@/server/fhir/search';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return safely(() => fhirResponse(capabilities(liveState(), fhirBase(request), {
    params: fhirParams(request), accept: request.headers.get('accept'),
  })));
}

export const POST = readOnly;
export const PUT = readOnly;
export const PATCH = readOnly;
export const DELETE = readOnly;
