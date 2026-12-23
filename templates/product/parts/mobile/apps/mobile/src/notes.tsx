import type { Note } from "@app/contracts";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";

type Props = { notes: Note[] | undefined; failed: boolean; onRetry: () => void };

/** This is the example of the template. Replace it with your first story. */
export function Notes({ notes, failed, onRetry }: Props) {
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text role="heading" style={styles.title}>
        __NAME__
      </Text>
      {failed && (
        <>
          <Text role="alert">The notes could not be loaded.</Text>
          <Pressable role="button" onPress={onRetry}>
            <Text>Try again</Text>
          </Pressable>
        </>
      )}
      {!failed && !notes && <Text>Loading…</Text>}
      {notes?.length === 0 && <Text>There are no notes yet.</Text>}
      {notes?.map(({ id, text }) => (
        <Text key={id}>{text}</Text>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { gap: 12, padding: 24, paddingTop: 72 },
  title: { fontSize: 24, fontWeight: "600" },
});
