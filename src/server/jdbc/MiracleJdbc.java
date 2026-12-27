import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.Base64;
import java.util.Properties;
import java.util.ServiceConfigurationError;

/** One JDK 11+ source-file process per operation. Only the selected JARs are on its class path. */
public final class MiracleJdbc {
    private static final String DEFAULT_SCHEMA = "(default)";
    private static volatile Statement running;
    private static final OutputStream output = new BufferedOutputStream(new FileOutputStream(FileDescriptor.out));

    private String mode, driverClass, url, user, password, catalog, schema, table, sql;
    private int timeout, cellLimit;
    private long remainingRows, remainingBytes, offset;

    private static class Failure extends Exception {
        Failure(String message) { super(message); }
    }

    // Length-prefixed fields allow arbitrary text, including newlines, without putting secrets in argv.
    private static String field(DataInputStream in) throws IOException {
        int size = in.readInt();
        if (size < 0 || size > 4_000_000) throw new IOException();
        byte[] bytes = new byte[size];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private void read() throws IOException {
        DataInputStream in = new DataInputStream(new BufferedInputStream(System.in));
        mode = field(in);
        driverClass = field(in);
        url = field(in);
        user = field(in);
        password = field(in);
        catalog = field(in);
        schema = field(in);
        table = field(in);
        sql = field(in);
        timeout = Integer.parseInt(field(in));
        remainingRows = Long.parseLong(field(in));
        remainingBytes = Long.parseLong(field(in));
        offset = Long.parseLong(field(in));
        cellLimit = (int) Math.min(16L * 1024 * 1024, remainingBytes);
    }

    private Connection connect() throws Exception {
        DriverManager.setLoginTimeout(timeout);
        Driver driver;
        if (driverClass.isEmpty()) {
            try {
                driver = DriverManager.getDriver(url);
            } catch (SQLException e) {
                throw new Failure("Не найден драйвер для этого JDBC URL. Проверьте JAR и укажите класс драйвера вручную.");
            }
        } else {
            driver = Class.forName(driverClass, false, MiracleJdbc.class.getClassLoader())
                          .asSubclass(Driver.class).getDeclaredConstructor().newInstance();
        }
        Properties credentials = new Properties();
        if (!user.isEmpty()) credentials.setProperty("user", user);
        if (!password.isEmpty()) credentials.setProperty("password", password);
        Connection db = driver.connect(url, credentials);
        if (db == null) throw new Failure("Выбранный JDBC-драйвер не поддерживает этот URL.");
        return db;
    }

    private void execute() throws Exception {
        try (Connection db = connect()) {
            if (mode.equals("query") || mode.equals("test")) {
                if (!catalog.isEmpty()) db.setCatalog(catalog);
                if (!schema.isEmpty() && !schema.equals(DEFAULT_SCHEMA)) db.setSchema(schema);
                if (mode.equals("query")) {
                    query(db);
                } else {
                    DatabaseMetaData meta = db.getMetaData();
                    line("[\"columns\",[\"version\",\"VARCHAR\"]]");
                    row(meta.getDatabaseProductName() + " " + meta.getDatabaseProductVersion());
                }
            } else {
                metadata(db);
            }
        }
    }

    private void query(Connection db) throws Exception {
        try (Statement statement = db.createStatement()) {
            running = statement;
            // Some drivers support these hints only as connection properties.
            try { statement.setQueryTimeout(timeout); } catch (SQLException | AbstractMethodError ignored) {}
            try { statement.setFetchSize(500); } catch (SQLException | AbstractMethodError ignored) {}
            // Execute exactly once: a write may itself return a result set.
            if (!statement.execute(sql)) {
                long count = updateCount(statement);
                if (count < 0) {
                    line("[\"columns\"]");
                } else {
                    line("[\"columns\",[\"affected_rows\",\"BIGINT\"]]");
                    row(count > 9007199254740991L ? Long.toString(count) : count);
                }
                return;
            }
            try (ResultSet rs = statement.getResultSet()) {
                ResultSetMetaData meta = rs.getMetaData();
                int count = meta.getColumnCount();
                int[] types = new int[count];
                StringBuilder header = new StringBuilder("[\"columns\"");
                for (int i = 1; i <= count; i++) {
                    types[i - 1] = meta.getColumnType(i);
                    String type = meta.getColumnTypeName(i), label = meta.getColumnLabel(i);
                    if (label == null || label.isEmpty()) label = meta.getColumnName(i);
                    header.append(",[").append(json(label)).append(',')
                          .append(json(type == null || type.isEmpty() ? "VARCHAR" : type)).append(']');
                }
                line(header.append(']').toString());
                while (rs.next()) {
                    StringBuilder data = startRow();
                    for (int i = 1; i <= count; i++) append(data, cell(rs, i, types[i - 1]));
                    endRow(data);
                }
            }
        } finally {
            running = null;
        }
    }

    private static long updateCount(Statement statement) throws SQLException {
        try {
            return statement.getLargeUpdateCount();
        } catch (SQLFeatureNotSupportedException | UnsupportedOperationException | AbstractMethodError ignored) {
            // JDBC versions before 4.2 expose only the 32-bit counter.
        }
        try {
            return statement.getUpdateCount();
        } catch (SQLFeatureNotSupportedException | UnsupportedOperationException | AbstractMethodError ignored) {
            return -1;
        }
    }

    private Object cell(ResultSet rs, int i, int type) throws Exception {
        switch (type) {
            case Types.BOOLEAN:
                boolean flag = rs.getBoolean(i);
                return rs.wasNull() ? null : flag;
            case Types.BIT:
                Object bits = rs.getObject(i);
                if (bits == null || bits instanceof Boolean) return bits;
                return rs.getString(i);
            case Types.TINYINT: case Types.SMALLINT: case Types.INTEGER: case Types.BIGINT:
                String integer = rs.getString(i);
                if (integer == null) return null;
                try {
                    long n = Long.parseLong(integer);
                    if (n >= -9007199254740991L && n <= 9007199254740991L) return n;
                } catch (NumberFormatException ignored) {}
                return integer;
            case Types.FLOAT: case Types.REAL: case Types.DOUBLE:
                double n = rs.getDouble(i);
                if (rs.wasNull()) return null;
                if (Double.isFinite(n)) return n;
                return Double.toString(n);
            case Types.BINARY: case Types.VARBINARY: case Types.LONGVARBINARY: case Types.BLOB:
                try (InputStream stream = rs.getBinaryStream(i)) {
                    if (stream == null) return null;
                    int binaryLimit = (cellLimit / 4) * 3;
                    byte[] bytes = stream.readNBytes(binaryLimit + 1);
                    if (bytes.length > binaryLimit) throw oversizedCell();
                    return Base64.getEncoder().encodeToString(bytes);
                }
            case Types.CLOB: case Types.NCLOB: case Types.LONGVARCHAR: case Types.LONGNVARCHAR:
                try (Reader reader = rs.getCharacterStream(i)) {
                    if (reader == null) return null;
                    StringBuilder text = new StringBuilder();
                    char[] buf = new char[8192];
                    for (int count; (count = reader.read(buf)) != -1;) {
                        if (text.length() + count > cellLimit) throw oversizedCell();
                        text.append(buf, 0, count);
                    }
                    return text.toString();
                } catch (SQLFeatureNotSupportedException ignored) {
                    return rs.getString(i);
                }
            default:
                // Preserve decimal precision, temporal fractions, offsets and vendor-specific text.
                return rs.getString(i);
        }
    }

    private static Failure oversizedCell() {
        return new Failure("Слишком большая ячейка JDBC. Ограничьте размер значения в запросе.");
    }

    // JDBC metadata takes SQL patterns even when a single table was requested.
    private static String pattern(DatabaseMetaData meta, String name) throws SQLException {
        if (name == null || name.isEmpty()) return null;
        String escape;
        try { escape = meta.getSearchStringEscape(); }
        catch (SQLFeatureNotSupportedException ignored) { return name; }
        if (escape == null || escape.isEmpty()) return name;
        return name.replace(escape, escape + escape).replace("%", escape + "%").replace("_", escape + "_");
    }

    private void metadata(Connection db) throws Exception {
        DatabaseMetaData meta = db.getMetaData();
        String cat = catalog.isEmpty() ? null : catalog;
        if (cat == null) {
            try { cat = db.getCatalog(); } catch (SQLFeatureNotSupportedException | AbstractMethodError ignored) {}
            if (cat != null && cat.isEmpty()) cat = null;
        }
        if (mode.equals("schemas")) {
            line("[\"columns\",[\"schema\",\"VARCHAR\"]]");
            boolean any = false;
            try (ResultSet rs = meta.getSchemas()) {
                boolean hasCatalog = cat != null && rs.getMetaData().getColumnCount() > 1;
                while (rs.next()) {
                    String name = rs.getString(1);
                    String owner = hasCatalog ? rs.getString(2) : null;
                    if (owner != null && !owner.isEmpty() && !owner.equals(cat)) continue;
                    if (name == null || name.isEmpty()) continue;
                    any = true;
                    if (offset-- > 0) continue;
                    row(name);
                    if (remainingRows == 0) return;
                }
            } catch (SQLFeatureNotSupportedException | AbstractMethodError ignored) {}
            if (!any && offset == 0) row(DEFAULT_SCHEMA);
            return;
        }
        boolean all = mode.equals("allTables");
        boolean columns = mode.equals("columns");
        if (!all && !columns && !mode.equals("tables")) throw new Failure("Неизвестный режим JDBC.");
        String scope = all || schema.equals(DEFAULT_SCHEMA) || schema.isEmpty() ? null : schema;
        String filter = pattern(meta, scope);
        if (columns) {
            line("[\"columns\",[\"table\",\"VARCHAR\"],[\"name\",\"VARCHAR\"],[\"type\",\"VARCHAR\"],[\"position\",\"INTEGER\"]]");
        } else if (all) {
            line("[\"columns\",[\"schema\",\"VARCHAR\"],[\"name\",\"VARCHAR\"]]");
        } else {
            line("[\"columns\",[\"name\",\"VARCHAR\"]]");
        }
        try (ResultSet rs = columns
                ? meta.getColumns(cat, filter, pattern(meta, table), null)
                : meta.getTables(cat, filter, null, null)) {
            while (rs.next()) {
                String owner = rs.getString("TABLE_SCHEM");
                String name = rs.getString("TABLE_NAME");
                if (scope != null && !scope.equals(owner)) continue;
                if (!table.isEmpty() && !table.equals(name)) continue;
                if (offset-- > 0) continue;
                if (columns) {
                    row(name, rs.getString("COLUMN_NAME"), rs.getString("TYPE_NAME"), rs.getInt("ORDINAL_POSITION"));
                } else if (all) {
                    row(owner == null || owner.isEmpty() ? DEFAULT_SCHEMA : owner, name);
                } else {
                    row(name);
                }
                if (!all && remainingRows == 0) return;
            }
        }
    }

    private static String json(Object value) {
        if (value == null || value instanceof Number || value instanceof Boolean) return String.valueOf(value);
        String text = (String) value;
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c == '\n') out.append("\\n");
            else if (c == '\t') out.append("\\t");
            else if (c == '\r') out.append("\\r");
            else if (c == '\b') out.append("\\b");
            else if (c == '\f') out.append("\\f");
            else if (Character.isHighSurrogate(c) && i + 1 < text.length() && Character.isLowSurrogate(text.charAt(i + 1)))
                out.append(c).append(text.charAt(++i));
            else if (c < 32 || Character.isSurrogate(c)) out.append("\\u").append(Integer.toHexString(0x10000 | c), 1, 5);
            else out.append(c);
        }
        return out.append('"').toString();
    }

    private StringBuilder startRow() throws Failure {
        if (remainingRows-- <= 0) throw new Failure("Превышен лимит строк результата JDBC.");
        return new StringBuilder("[\"row\"");
    }

    private void append(StringBuilder data, Object value) throws Failure {
        if (value instanceof String) {
            String text = (String) value;
            if (text.length() > cellLimit ||
                (text.length() > cellLimit / 3 && text.getBytes(StandardCharsets.UTF_8).length > cellLimit))
                throw oversizedCell();
        }
        data.append(',').append(json(value));
        if (data.length() - 5 > remainingBytes) throw new Failure("Превышен лимит размера результата JDBC.");
    }

    private void endRow(StringBuilder data) throws Exception {
        byte[] bytes = data.append(']').toString().getBytes(StandardCharsets.UTF_8);
        remainingBytes -= bytes.length - 6; // Exclude the "row", protocol prefix.
        if (remainingBytes < 0) throw new Failure("Превышен лимит размера результата JDBC.");
        output.write(bytes);
        output.write('\n');
    }

    private void row(Object... values) throws Exception {
        StringBuilder data = startRow();
        for (Object value : values) append(data, value);
        endRow(data);
    }

    private static void line(String data) throws IOException {
        output.write(data.getBytes(StandardCharsets.UTF_8));
        output.write('\n');
    }

    private static String diagnostic(Throwable error) {
        if (error instanceof Failure) return error.getMessage();
        if (error instanceof UnsupportedClassVersionError) return "Для этого JDBC-драйвера нужна более новая версия JDK.";
        if (error instanceof ReflectiveOperationException || error instanceof ClassCastException ||
            error instanceof LinkageError || error instanceof ServiceConfigurationError)
            return "Не удалось загрузить JDBC-драйвер. Проверьте имя класса, версию JDK и зависимости JAR.";
        if (error instanceof SQLTimeoutException) return "Истекло время ожидания JDBC.";
        if (error instanceof SQLFeatureNotSupportedException) return "Драйвер JDBC не поддерживает эту операцию.";
        // Driver messages may include credentials, URL parameters or source data.
        if (error instanceof SQLException) {
            SQLException e = (SQLException) error;
            String state = e.getSQLState();
            String reason = "Ошибка JDBC";
            if (state != null && state.matches("[A-Z0-9]{5}")) {
                if (state.startsWith("28")) reason = "Ошибка авторизации JDBC";
                if (state.startsWith("08")) reason = "Ошибка соединения JDBC";
                if (state.startsWith("42")) reason = "Ошибка SQL или недостаточно прав";
                reason += " (SQLState " + state + ")";
            }
            return reason + ", код " + e.getErrorCode() + ".";
        }
        return "Не удалось выполнить операцию JDBC. Проверьте JAR и параметры подключения.";
    }

    public static void main(String[] args) throws IOException {
        // A driver's logging must never become part of the row stream.
        System.setOut(new PrintStream(OutputStream.nullOutputStream()));
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            Statement current = running;
            if (current != null) {
                try { current.cancel(); } catch (SQLException ignored) {}
            }
        }));
        int status = 0;
        try {
            MiracleJdbc operation = new MiracleJdbc();
            operation.read();
            operation.execute();
            line("[\"done\"]");
        } catch (Throwable error) {
            line("[\"error\"," + json(diagnostic(error)) + "]");
            status = 1;
        }
        output.flush();
        System.exit(status);
    }
}
