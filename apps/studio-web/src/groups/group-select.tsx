import { Field, Select } from "../components/form.js";
import { useGroups } from "../lists.js";

type Props = {
  value: string;
  onChange: (name: string) => void;
  disabled?: boolean;
  /** The name of a new workspace that can be chosen too. Its value is "". */
  fresh?: string;
};

/** Where a repo goes. */
export function GroupSelect({ value, onChange, disabled = false, fresh }: Props) {
  const groups = useGroups().data?.workspaces ?? [];
  return (
    <Field label="Workspace" className="max-w-[372px]">
      <Select value={value} disabled={disabled} onChange={({ target }) => onChange(target.value)}>
        {fresh !== undefined && <option value="">A new one: {fresh}</option>}
        {groups.map(({ name }) => (
          <option key={name}>{name}</option>
        ))}
      </Select>
    </Field>
  );
}
