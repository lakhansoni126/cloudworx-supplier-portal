export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new ApiError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (message: string, code = 'CONFLICT', details: Record<string, unknown> = {}) => new ApiError(409, code, message, details);
export const unprocessable = (code: string, message: string, details: Record<string, unknown> = {}) => new ApiError(422, code, message, details);
export const badRequest = (message: string, details: Record<string, unknown> = {}) => new ApiError(400, 'VALIDATION_ERROR', message, details);
