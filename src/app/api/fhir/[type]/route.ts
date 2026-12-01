/**
 * GET /api/fhir/<Type>?<params>: FHIR R4 search, answered with a searchset Bundle (P2-19).
 * Types: Task (concerns), Appointment (slots), Device (scanners), Patient. Read-only: POST here
 * would be a create, so it gets a 405 (POST search is /api/fhir/<Type>/_search).
 */
import { fhirBase, fhirParams, fhirResponse, liveState, prefersStrict, readOnly, safely } from '@/server/fhir/http';
import { search } from '@/server/fhir/search';

export const dynamic = 'force-dynamic';

export function GET(request: Request, { params }: { params: Promise<{ type: string }> }) {
  return safely(async () => {
    const { type } = await params;
    return fhirResponse(search(liveState(), {
      base: fhirBase(request),
      type,
      params: fhirParams(request),
      strict: prefersStrict(request),
      accept: request.headers.get('accept'),
    }));
  });
}

export const POST = readOnly;
export const PUT = readOnly;
export const PATCH = readOnly;
export const DELETE = readOnly;
