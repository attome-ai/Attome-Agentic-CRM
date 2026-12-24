import { Pipe, PipeTransform, inject } from '@angular/core';
import { Router, UrlTree } from '@angular/router';

/**
 * An address ready for `[routerLink]`: a written one keeps its `?…`, which a
 * plain string would lose, and a list of commands stays as it is.
 */
@Pipe({ name: 'address', standalone: true })
export class AddressPipe implements PipeTransform {
  private readonly router = inject(Router);

  transform(link: string | readonly unknown[]): UrlTree | readonly unknown[] {
    return typeof link === 'string' ? this.router.parseUrl(link) : link;
  }
}
