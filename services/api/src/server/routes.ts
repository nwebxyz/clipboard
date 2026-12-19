import type { DescService } from '@bufbuild/protobuf';
import type { ConnectRouter } from '@connectrpc/connect';

/*
 * Services are public or authenticated by name (proto rule 4):
 * `Public<Domain>Service` or `Auth<Domain>Service`. With login off, no
 * Auth*Service is mounted and its calls get `unimplemented`.
 */

export interface ServiceRegistration {
  readonly service: DescService;
  /** A PublicHandler or AuthHandler implementing the service's methods. */
  readonly impl: object;
}

export interface Services {
  readonly public: readonly ServiceRegistration[];
  readonly auth: readonly ServiceRegistration[];
}

export function serviceKind(service: DescService): 'public' | 'auth' {
  if (/^Public[A-Za-z0-9]*Service$/.test(service.name)) {
    return 'public';
  }
  if (/^Auth[A-Za-z0-9]*Service$/.test(service.name)) {
    return 'auth';
  }
  throw new Error(
    `${service.typeName} is neither a Public*Service nor an Auth*Service`,
  );
}

export function registerServices(
  router: ConnectRouter,
  services: Services,
  loginOn: boolean,
): void {
  for (const { service } of services.public) {
    if (serviceKind(service) !== 'public') {
      throw new Error(`${service.typeName} is not a Public*Service`);
    }
  }
  for (const { service } of services.auth) {
    if (serviceKind(service) !== 'auth') {
      throw new Error(`${service.typeName} is not an Auth*Service`);
    }
  }
  for (const { service, impl } of services.public) {
    router.service(service, impl as never);
  }
  if (!loginOn) {
    return;
  }
  for (const { service, impl } of services.auth) {
    router.service(service, impl as never);
  }
}
