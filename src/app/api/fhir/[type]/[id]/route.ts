/**
 * GET /api/fhir/<Type>/<id>: FHIR R4 read of one resource, or a 404 OperationOutcome (P2-19).
 * POST /api/fhir/<Type>/_search: search with a form body. Every other write gets a 405.
 */
import { fhirParams, fhirResponse, liveState, postSearch, readOnly, safely } from '@/server/fhir/http';
import { read } from '@/server/fhir/search';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ type: string; id: string }> };

export function GET(request: Request, { params }: Context) {
  return safely(async () => {
    const { type, id } = await params;
    return fhirResponse(read(liveState(), type, id, { params: fhirParams(request), accept: request.headers.get('accept') }));
  });
}

export function POST(request: Request, { params }: Context) {
  return safely(async () => {
    const { type, id } = await params;
    return id === '_search' ? postSearch(request, type) : readOnly();
  });
}

export const PUT = readOnly;
export const PATCH = readOnly;
export const DELETE = readOnly;
