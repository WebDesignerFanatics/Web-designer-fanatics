
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;

    if (!url || !key) {
      return res.status(500).json({
        error: "Server configuration unavailable."
      });
    }

    const headers = {
      apikey: key,
      "Content-Type": "application/json"
    };

    async function read(table, params) {
      const response = await fetch(
        `${url}/rest/v1/${table}?${params}`,
        {
          headers,
          signal: AbortSignal.timeout(8000)
        }
      );

      if (!response.ok) {
        throw new Error("Database request failed.");
      }

      return response.json();
    }

    const settingsRows = await read(
      "booking_settings",
      "id=eq.1&select=*"
    );

    const settings = settingsRows[0];

    if (!settings) {
      throw new Error("Booking settings missing.");
    }

    if (!settings.booking_enabled) {
      return res.status(200).json({
        booking_enabled: false,
        dates: []
      });
    }

    const timezone = settings.timezone;
    const duration = settings.duration_minutes;
    const buffer = settings.buffer_minutes;
    const notice = settings.minimum_notice_hours;
    const advance = settings.advance_booking_days;

    if (
      !Number.isInteger(duration) ||
      duration <= 0 ||
      !Number.isInteger(buffer) ||
      buffer < 0 ||
      !Number.isInteger(advance) ||
      advance < 0 ||
      advance > 366 ||
      !Number.isInteger(notice) ||
      notice < 0
    ) {
      throw new Error("Invalid booking settings.");
    }

    const now = Date.now();
    const minute = 60000;
    const earliest = now + notice * 60 * minute;

    const formatter = new Intl.DateTimeFormat(
      "en-CA",
      {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
      }
    );

    function localParts(timestamp) {
      return Object.fromEntries(
        formatter.formatToParts(
          new Date(timestamp)
        )
        .filter(p => p.type !== "literal")
        .map(p => [p.type, p.value])
      );
    }

    function localToUTC(date, time) {
      const target = Date.parse(
        `${date}T${time}:00Z`
      );

      let guess = target;

      for (let i = 0; i < 4; i++) {
        const p = localParts(guess);

        const represented = Date.parse(
          `${p.year}-${p.month}-${p.day}T` +
          `${p.hour}:${p.minute}:${p.second}Z`
        );

        const difference = target - represented;

        guess += difference;

        if (difference === 0) break;
      }

      const p = localParts(guess);

      if (
        `${p.year}-${p.month}-${p.day}` !== date ||
        `${p.hour}:${p.minute}` !== time
      ) {
        return NaN;
      }

      return guess;
    }

    function timeToMinutes(time) {
      const [h, m] = time.split(":").map(Number);
      return h * 60 + m;
    }

    function minutesToTime(value) {
      return (
        String(Math.floor(value / 60))
          .padStart(2, "0") +
        ":" +
        String(value % 60).padStart(2, "0")
      );
    }

    const today = localParts(now);

    const baseDate = Date.UTC(
      Number(today.year),
      Number(today.month) - 1,
      Number(today.day)
    );

    const lastDate = new Date(
      baseDate + advance * 86400000
    ).toISOString().slice(0, 10);

    const horizon = localToUTC(
      lastDate,
      "23:59"
    ) + (buffer + duration + 1) * minute;

    async function readAll(table, params) {
      const rows = [];
      const limit = 500;

      for (let offset = 0; ; offset += limit) {
        const page = await read(
          table,
          `${params}&order=id.asc` +
          `&limit=${limit}&offset=${offset}`
        );

        rows.push(...page);

        if (page.length < limit) break;

        if (rows.length >= 20000) {
          throw new Error("Availability limit exceeded.");
        }
      }

      return rows;
    }

    const upper = encodeURIComponent(
      new Date(horizon).toISOString()
    );

    const [appointments, blockedDates] =
      await Promise.all([
        readAll(
          "appointments",
          "select=start_at,end_at,buffer_minutes" +
          "&status=in.(Pending,Confirmed,Completed,No%20Show)" +
          `&start_at=lt.${upper}`
        ),
        readAll(
          "blocked_dates",
          "select=start_at,end_at" +
          "&active=eq.true" +
          `&start_at=lt.${upper}` +
          "&end_at=gt." +
          encodeURIComponent(new Date(now).toISOString())
        )
      ]);

    const busy = appointments.map(item => ({
      start: Date.parse(item.start_at),
      end: Date.parse(item.end_at) +
        Number(item.buffer_minutes) * minute
    })).filter(item => item.end > now);

    const blocked = blockedDates.map(item => ({
      start: Date.parse(item.start_at),
      end: Date.parse(item.end_at)
    }));

    const opening = timeToMinutes(
      settings.start_time
    );

    const closing = timeToMinutes(
      settings.end_time
    );

    const dates = [];

    for (let day = 0; day <= advance; day++) {
      const dateObject = new Date(
        baseDate + day * 86400000
      );

      const date = dateObject
        .toISOString()
        .slice(0, 10);

      const weekday = dateObject.getUTCDay();

      if (!settings.available_days.includes(weekday)) {
        continue;
      }

      const slots = [];

      for (
        let time = opening;
        time + duration <= closing;
        time += duration + buffer
      ) {
        const localTime = minutesToTime(time);

        const start = localToUTC(
          date,
          localTime
        );

        if (!Number.isFinite(start)) continue;

        const end = start + duration * minute;
        const reservedEnd = end + buffer * minute;

        if (start < earliest) continue;

        const conflict = busy.some(item =>
          start < item.end &&
          reservedEnd > item.start
        );

        const isBlocked = blocked.some(item =>
          start < item.end &&
          reservedEnd > item.start
        );

        if (conflict || isBlocked) continue;

        slots.push({
          start_at: new Date(start).toISOString(),
          end_at: new Date(end).toISOString(),
          time: localTime,
          label: new Intl.DateTimeFormat(
            "en-US",
            {
              timeZone: timezone,
              hour: "numeric",
              minute: "2-digit",
              hour12: true
            }
          ).format(new Date(start))
        });
      }

      if (slots.length > 0) {
        dates.push({ date, slots });
      }
    }

    return res.status(200).json({
      booking_enabled: true,
      consultation_name: settings.consultation_name,
      price_cents: settings.price_cents,
      duration_minutes: duration,
      buffer_minutes: buffer,
      timezone,
      consultation_method: settings.consultation_method,
      dates
    });

  } catch (error) {
    console.error("Availability API failed.");

    return res.status(500).json({
      error: "Unable to load availability. Please try again."
    });
  }
};
