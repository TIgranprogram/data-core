/** Выполняем действие отдельно по каждой заявке. Выбор снимается только с успешных строк. */
export async function applyRequestRows(rows, write) {
  const succeededIds = [];
  const failures = [];
  for (const row of rows) {
    try {
      await write(row);
      succeededIds.push(row.id);
    } catch (error) {
      if (error?.sessionCancelled) throw error;
      const label = row.num ? '№' + row.num : row.title || row.id;
      failures.push(label + ' — ' + error.message);
    }
  }
  return { succeededIds, failures };
}
