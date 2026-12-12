export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  quote?: boolean;
  href?: string;
}
export function messageRuns(source: string): Run[];
export function speechText(source: string): string;
