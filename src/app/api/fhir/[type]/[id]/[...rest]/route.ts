/**
 * /api/fhir/<Type>/<id>/... : history (_history, vread) and instance operations are not
 * supported. R4 http.html: answer with a 404 and an OperationOutcome that says so, not an
 * HTML page.
 */
import { fhirResponse, readOnly } from '@/server/fhir/http';
import { outcome } from '@/server/fhir/search';

export const dynamic = 'force-dynamic';

export function GET() {
  return fhirResponse(outcome(404, 'not-supported', 'History (_history, vread) and operations are not supported by this read-only export.'));
}

export const POST = readOnly;
export const PUT = readOnly;
export const PATCH = readOnly;
export const DELETE = readOnly;
