import type { RequestHandler } from 'express';
import { sendError } from '../utils/apiResponse.js';

export const notFound: RequestHandler = (_req, res) =>
  sendError(res, 404, 'NOT_FOUND', 'The requested resource was not found.');
