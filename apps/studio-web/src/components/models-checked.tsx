const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** Such as "December 27, 2026", from the date in the list of models. */
export const dayOf = (date: string) => day.format(new Date(date));

export const ModelsChecked = ({ date }: { date: string }) => (
  <p className="text-quiet">A person checked this list of models on {dayOf(date)}.</p>
);
