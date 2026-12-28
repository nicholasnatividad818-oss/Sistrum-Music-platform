import { createAmazonAuthHandler } from './handler.ts';

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response | Promise<Response>): void;
};

Deno.serve(createAmazonAuthHandler((name) => Deno.env.get(name)));
