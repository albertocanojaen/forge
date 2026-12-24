import { Choice, Field, Select } from "../components/form.js";

type Props = {
  owners: string[];
  owner: string;
  hidden: boolean;
  disabled: boolean;
  onOwner: (owner: string) => void;
  onHidden: (hidden: boolean) => void;
};

/** Whose repo it will be, and who can see it. */
export const OwnerFields = ({ owners, owner, hidden, disabled, onOwner, onHidden }: Props) => (
  <>
    <Field label="Owner">
      <Select value={owner} disabled={disabled} onChange={(event) => onOwner(event.target.value)}>
        {owners.map((one) => (
          <option key={one}>{one}</option>
        ))}
      </Select>
    </Field>
    <Choice
      type="checkbox"
      checked={hidden}
      disabled={disabled}
      onChange={(event) => onHidden(event.target.checked)}
    >
      Private
    </Choice>
  </>
);
