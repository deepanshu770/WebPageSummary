export const ERROR_STATUS = Object.freeze({
  INVALID_URL: 400,
  BLOCKED_URL: 403,
  TOO_LARGE: 413,
  NOT_HTML: 415,
  NO_CONTENT: 422,
  RATE_LIMITED: 429,
  FETCH_FAILED: 502,
  AI_FAILED: 502,
  TIMEOUT: 504,
});

/**
 * Typed application error mapped to a public API error code and HTTP status.
 */
export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_STATUS} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 502;
  }
}

/**
 * Normalizes any thrown error into a safe HTTP status and JSON body.
 * @param {unknown} err
 * @returns {{ status: number, body: { error: { code: string, message: string } } }}
 */
export function toErrorResponse(err) {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: {
        error: {
          code: err.code,
          message: err.message,
        },
      },
    };
  }

  if (err && typeof err === 'object' && err.type === 'entity.parse.failed') {
    return {
      status: ERROR_STATUS.INVALID_URL,
      body: {
        error: {
          code: 'INVALID_URL',
          message: 'Request body must be valid JSON containing a url field.',
        },
      },
    };
  }

  return {
    status: 502,
    body: {
      error: {
        code: 'FETCH_FAILED',
        message: 'An unexpected server error occurred while processing the request.',
      },
    },
  };
}
