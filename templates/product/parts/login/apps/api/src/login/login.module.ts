import { type User, userSchema } from "@app/contracts";
import {
  type CanActivate,
  Controller,
  createParamDecorator,
  type DynamicModule,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
  Module,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { fromNodeHeaders } from "better-auth/node";
import type { Request } from "express";
import type { Auth } from "./auth.ts";

const AUTH = Symbol("auth");
const users = new WeakMap<Request, User>();

/** Put `@UseGuards(SessionGuard)` on every controller that is not for everybody. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) throw new UnauthorizedException("Sign in first.");
    users.set(request, userSchema.parse(session.user));
    return true;
  }
}

/** The person who asks. Only works behind `SessionGuard`. */
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): User => {
  const user = users.get(context.switchToHttp().getRequest<Request>());
  if (!user) throw new Error("This route needs @UseGuards(SessionGuard).");
  return user;
});

@Controller("me")
@UseGuards(SessionGuard)
class MeController {
  @Get()
  me(@CurrentUser() user: User): User {
    return user;
  }
}

@Module({})
class LoginModule {}

export const loginModule = (auth: Auth): DynamicModule => ({
  module: LoginModule,
  // Every module can use the guard.
  global: true,
  controllers: [MeController],
  providers: [{ provide: AUTH, useValue: auth }, SessionGuard],
  exports: [AUTH, SessionGuard],
});
