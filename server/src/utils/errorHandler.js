function sendError(response, status, code, message) {
  return response.status(status).json({
    success: false,
    code,
    message,
  });
}

export function handleUnexpectedError(error, request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  if (error?.type === 'entity.parse.failed') {
    return sendError(
      response,
      400,
      'INVALID_JSON',
      'Request body contains invalid JSON',
    );
  }

  if (error?.type === 'entity.too.large') {
    return sendError(
      response,
      413,
      'REQUEST_TOO_LARGE',
      'Request body is too large',
    );
  }

  console.error('Unhandled API error', {
    name: error?.name || 'Error',
    code: error?.code || null,
    status: error?.status || 500,
    method: request.method,
    path: request.path,
  });

  return sendError(
    response,
    500,
    'INTERNAL_SERVER_ERROR',
    'Internal server error',
  );
}
