import request from 'supertest';
import app from '../../src/app';

describe('GET /health', () => {
  it('returns 200 with service health payload', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        status: 'ok',
        service: 'tomato-live-backend',
        environment: expect.any(String),
        timestamp: expect.any(String),
        uptimeSeconds: expect.any(Number),
      }),
    );
  });

  it('returns 404 JSON error for unknown routes', async () => {
    const response = await request(app).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual(
      expect.objectContaining({
        status: 'error',
        message: 'Route not found: GET /does-not-exist',
      }),
    );
  });
});
