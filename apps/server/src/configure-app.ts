import { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import { join } from 'node:path';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { Server } from 'node:http';
import { Socket } from 'node:net';

export function configureApp(
  app: NestExpressApplication,
  options: { development?: boolean; webDevUrl?: string } = {},
): void {
  app.setGlobalPrefix('api');
  app.useWebSocketAdapter(new WsAdapter(app));
  if (options.development ?? process.env.NODE_ENV === 'development') {
    const proxy = createProxyMiddleware({
      target: options.webDevUrl ?? 'http://127.0.0.1:5173',
      changeOrigin: true,
      pathFilter: (path) => path === '/web' || path.startsWith('/web/'),
    });
    app.use(proxy);
    const server = app.getHttpServer() as Server;
    server.on('upgrade', (request, socket, head) => {
      if (request.url?.startsWith('/web/')) {
        proxy.upgrade(request, socket as Socket, head);
      }
    });
  } else {
    app.useStaticAssets(join(__dirname, 'web'), { prefix: '/web' });
  }
}
