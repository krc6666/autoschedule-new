// Shared by local verification, pre-commit and CI. Unknown runtime paths stay conservative.
export function verificationInput(file) {
  return !(
    file.endsWith(".md") ||
    /^(?:backups|docs\/acceptance|\.cursor|\.agents)\//.test(file)
  );
}

export function performanceTestsForChanges(files, allTests) {
  const selected = new Set();
  for (const file of files) {
    if (!verificationInput(file)) continue;
    if (file.startsWith("tests/performance/")) {
      if (allTests.includes(file)) selected.add(file);
      else return allTests;
    } else if (file.startsWith("src/ui/")) {
      if (file.includes("history")) {
        for (const test of allTests)
          if (test.includes("history-page")) selected.add(test);
      }
    } else if (
      (file.startsWith("tests/") && !file.startsWith("tests/helpers/")) ||
      file.startsWith("supabase/") ||
      file.startsWith("docs/")
    ) {
      continue;
    } else {
      return allTests;
    }
  }
  return allTests.filter((file) => selected.has(file));
}
