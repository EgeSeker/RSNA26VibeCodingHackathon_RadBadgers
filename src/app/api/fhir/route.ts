/**
 * /api/fhir, the service base. System-level search and history are not supported (GET), and
 * batch or transaction (POST) would write, so they get a 405. Start at /api/fhir/metadata.
 */
import { fhirResponse, readOnly } from '@/server/fhir/http';
import { outcome } from '@/server/fhir/search';

export const dynamic = 'force-dynamic';

export function GET() {
  return fhirResponse(outcome(404, 'not-supported',
    'System-level search and history are not supported. Start at /api/fhir/metadata, or search one type, e.g. /api/fhir/Task.'));
}

export const POST = readOnly;
export const PUT = readOnly;
export const PATCH = readOnly;
export const DELETE = readOnly;
