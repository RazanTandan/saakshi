/** Minimal types for the parts of `bikram-sambat` the app uses (the package ships none). */
declare module "bikram-sambat" {
  interface BsDate {
    year: number;
    month: number;
    day: number;
  }
  const bs: {
    /** "YYYY-MM-DD" (AD) → BS date; throws outside the library's table. */
    toBik(greg: string): BsDate;
    toGreg(year: number, month: number, day: number): { year: number; month: number; day: number };
  };
  export default bs;
}
