/** Whether a field holds the code of a currency (`SAR`), so it is chosen from the list of them. */
export function holdsCurrency(field: { name: string; field_type: string } | null | undefined): boolean {
  return field?.field_type === 'text' && /(?:^|_)currency(?:_code)?$/.test(field.name);
}
