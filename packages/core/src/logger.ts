import pino from "pino";

let logger: pino.Logger | null = null;

export function getLogger(service: string): pino.Logger {
  if (!logger) {
    const pretty =
      process.env.NODE_ENV !== "production" && process.env.LOG_PRETTY !== "false";
    logger = pino({
      name: service,
      level: process.env.LOG_LEVEL || "info",
      base: { service },
      ...(pretty
        ? {
            transport: {
              target: "pino-pretty",
              options: { colorize: true, translateTime: "SYS:standard", ignore: "pid,hostname" },
            },
          }
        : {}),
    });
  }
  return logger;
}
