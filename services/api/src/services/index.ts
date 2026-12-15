import type { Services } from '../server/routes';

/*
 * Every service the API serves. Each domain adds its handlers here:
 * `Public_<Domain>.ts` (extends PublicHandler) under `public`,
 * `Auth_<Domain>.ts` (extends AuthHandler) under `auth`. CB-5 lays the
 * foundation only, so there are none yet.
 */
export const services: Services = {
  public: [],
  auth: [],
};
