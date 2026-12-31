
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body || {};

    const clean = (value, max) =>
      typeof value === "string"
        ? value.trim().slice(0, max)
        : "";

    const full_name = clean(body.full_name, 150);
    const business_name = clean(body.business_name, 150);
    const email = clean(body.email, 254).toLowerCase();
    const phone = clean(body.phone, 40);
    const service_type = clean(body.service_type, 150);
    const project_details = clean(body.project_details, 3000);
    const customer_notes = clean(body.customer_notes, 2000);
    const start_at = clean(body.start_at, 50);

    const token = clean(
      body["cf-turnstile-response"] ||
      body.turnstileToken, 2048
    );

    if (
      !full_name ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      phone.replace(/\D/g, "").length < 7 ||
      !start_at ||
      !token
    ) {
      return res.status(400).json({
        error: "Please complete all required fields."
      });
    }

    const requestedTime = new Date(start_at);

    if (!Number.isFinite(requestedTime.getTime())) {
      return res.status(400).json({
        error: "Invalid appointment time."
      });
    }

    const {
      TURNSTILE_SECRET_KEY,
      SUPABASE_URL,
      SUPABASE_SECRET_KEY,
      RESEND_API_KEY,
      RESEND_FROM_EMAIL,
      INQUIRY_NOTIFICATION_EMAIL
    } = process.env;

    if (
      !TURNSTILE_SECRET_KEY ||
      !SUPABASE_URL ||
      !SUPABASE_SECRET_KEY ||
      !RESEND_API_KEY ||
      !RESEND_FROM_EMAIL ||
      !INQUIRY_NOTIFICATION_EMAIL
    ) {
      throw new Error("Missing server configuration");
    }

    // Verify Cloudflare Turnstile

    const verification = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: TURNSTILE_SECRET_KEY,
          response: token
        })
      }
    );

    const verified = await verification.json();

    if (
      !verified.success ||
      ![
        "webdesignerfanatics.com",
        "www.webdesignerfanatics.com"
      ].includes(verified.hostname)
    ) {
      return res.status(403).json({
        error: "Security verification failed. Please try again."
      });
    }

    // Retrieve current availability

    const availabilityResponse = await fetch(
      "https://webdesignerfanatics.com/api/availability",
      { cache: "no-store" }
    );

    if (!availabilityResponse.ok) {
      throw new Error("Availability request failed");
    }

    const availability = await availabilityResponse.json();

    if (!availability.booking_enabled) {
      return res.status(503).json({
        error: "Online booking is currently unavailable."
      });
    }

    const slots = (availability.dates || [])
      .flatMap(day => day.slots || []);

    const selectedSlot = slots.find(slot =>
      new Date(slot.start_at).getTime() ===
      requestedTime.getTime()
    );

    if (!selectedSlot) {
      return res.status(409).json({
        error: "This appointment is no longer available. Please select another time."
      });
    }

    const headers = {
      apikey: SUPABASE_SECRET_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation"
    };

    // Legacy Supabase service-role JWT support
    if (SUPABASE_SECRET_KEY.startsWith("eyJ")) {
      headers.Authorization =
        `Bearer ${SUPABASE_SECRET_KEY}`;
    }

    const databaseUrl =
      SUPABASE_URL.replace(/\/$/, "") + "/rest/v1";

    // Retrieve current booking settings

    const settingsResponse = await fetch(
      `${databaseUrl}/booking_settings?id=eq.1&select=*`,
      { headers }
    );

    if (!settingsResponse.ok) {
      throw new Error("Booking settings request failed");
    }

    const settings = (await settingsResponse.json())[0];

    if (!settings || !settings.booking_enabled) {
      return res.status(503).json({
        error: "Booking is currently unavailable."
      });
    }

    const now = Date.now();

    const minimumTime =
      now + settings.minimum_notice_hours * 3600000;

    const maximumTime =
      now + settings.advance_booking_days * 86400000;

    if (
      requestedTime.getTime() < minimumTime ||
      requestedTime.getTime() > maximumTime
    ) {
      return res.status(409).json({
        error: "This appointment is outside the booking window."
      });
    }

    const endTime = new Date(
      requestedTime.getTime() +
      settings.duration_minutes * 60000
    );

    const reservedUntil = new Date(
      endTime.getTime() +
      settings.buffer_minutes * 60000
    );

    // Recheck blocked dates

    const blockedQuery = new URLSearchParams({
      select: "id",
      active: "eq.true",
      start_at: `lt.${reservedUntil.toISOString()}`,
      end_at: `gt.${requestedTime.toISOString()}`
    });

    const blockedResponse = await fetch(
      `${databaseUrl}/blocked_dates?${blockedQuery}`,
      { headers }
    );

    if (!blockedResponse.ok) {
      throw new Error("Blocked dates request failed");
    }

    if ((await blockedResponse.json()).length) {
      return res.status(409).json({
        error: "This appointment is no longer available."
      });
    }

    // Save appointment

    const appointment = {
      full_name,
      business_name: business_name || null,
      email,
      phone,
      service_type: service_type || null,
      project_details: project_details || null,
      customer_notes: customer_notes || null,
      consultation_type: settings.consultation_name,
      consultation_method: settings.consultation_method,
      start_at: requestedTime.toISOString(),
      end_at: endTime.toISOString(),
      timezone: settings.timezone,
      buffer_minutes: settings.buffer_minutes,
      status: settings.auto_confirm
        ? "Confirmed"
        : "Pending"
    };

    const bookingResponse = await fetch(
      `${databaseUrl}/appointments`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(appointment)
      }
    );

    const bookingResult = await bookingResponse.json();

    if (!bookingResponse.ok) {
      if (
        bookingResponse.status === 409 ||
        bookingResult.code === "23P01" ||
        bookingResult.code === "23505"
      ) {
        return res.status(409).json({
          error: "This appointment has already been reserved. Please choose another time."
        });
      }

      throw new Error("Appointment insertion failed");
    }

    const saved = bookingResult[0];

    const dateLabel = requestedTime.toLocaleDateString(
      "en-US",
      {
        timeZone: settings.timezone,
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric"
      }
    );

    const timeLabel = requestedTime.toLocaleTimeString(
      "en-US",
      {
        timeZone: settings.timezone,
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short"
      }
    );

    // Protect email HTML from user-supplied markup

    const escape = value => String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

    const template = (heading, content) => `
      <div style="background:#f1f5f9;padding:24px;font-family:Arial,sans-serif;">
        <div style="max-width:600px;margin:auto;background:#ffffff;border-radius:16px;overflow:hidden;">
          <div style="background:#111827;color:white;text-align:center;padding:32px;">
            <div style="background:#818cf8;color:#111827;width:52px;margin:auto;padding:12px;border-radius:12px;font-size:30px;font-weight:bold;">W</div>
            <h2>WEB DESIGNER FANATICS</h2>
            <p style="font-size:12px;letter-spacing:1px;">WEBSITE DESIGN • REDESIGNS • BUSINESS GROWTH</p>
          </div>
          <div style="padding:30px;color:#111827;line-height:1.7;">
            <h2>${heading}</h2>
            ${content}
          </div>
          <div style="background:#f8fafc;text-align:center;padding:24px;font-size:13px;color:#64748b;">
            Your vision. Our creativity. A website that works.
            <br><br>
            <a href="https://webdesignerfanatics.com">webdesignerfanatics.com</a>
            <br>
            contact@webdesignerfanatics.com
          </div>
        </div>
      </div>
    `;

    const details = `
      <div style="background:#eef2ff;padding:20px;border-radius:12px;">
        <strong>Consultation:</strong> ${escape(settings.consultation_name)}<br>
        <strong>Date:</strong> ${escape(dateLabel)}<br>
        <strong>Time:</strong> ${escape(timeLabel)}<br>
        <strong>Duration:</strong> ${settings.duration_minutes} minutes<br>
        <strong>Method:</strong> ${escape(settings.consultation_method)}<br>
        <strong>Status:</strong> ${escape(saved.status)}<br>
        <strong>Booking ID:</strong> ${escape(saved.id)}
      </div>
    `;

    const sendEmail = async (to, subject, html) => {
      const response = await fetch(
        "https://api.resend.com/emails",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            from: RESEND_FROM_EMAIL,
            to: [to],
            reply_to: "contact@webdesignerfanatics.com",
            subject,
            html
          })
        }
      );

      if (!response.ok) {
        throw new Error("Email delivery request failed");
      }
    };

    const emailResults = await Promise.allSettled([
      sendEmail(
        email,
        `Consultation ${saved.status} | Web Designer Fanatics`,
        template(
          `Consultation ${escape(saved.status)}`,
          `
            <p>Hello ${escape(full_name)},</p>
            <p>Thank you for scheduling a website consultation with Web Designer Fanatics.</p>
            ${details}
            <p>For confirmed appointments, we will call you at ${escape(phone)} at your scheduled time.</p>
            <p>We look forward to learning more about your business and discussing your website goals.</p>
          `
        )
      ),

      sendEmail(
        INQUIRY_NOTIFICATION_EMAIL,
        "New Website Consultation Booking",
        template(
          "New Consultation Booking",
          `
            <p>A customer has scheduled a consultation.</p>
            ${details}
            <p>
              <strong>Name:</strong> ${escape(full_name)}<br>
              <strong>Business:</strong> ${escape(business_name)}<br>
              <strong>Email:</strong> ${escape(email)}<br>
              <strong>Phone:</strong> ${escape(phone)}<br>
              <strong>Service:</strong> ${escape(service_type)}<br>
              <strong>Project details:</strong> ${escape(project_details)}<br>
              <strong>Notes:</strong> ${escape(customer_notes)}
            </p>
          `
        )
      )
    ]);

    if (emailResults.some(result =>
      result.status === "rejected"
    )) {
      console.error(
        "Booking email request failed:",
        saved.id
      );
    }

    // A saved booking remains valid even if email fails

    return res.status(201).json({
      success: true,
      message: `Your consultation is ${saved.status.toLowerCase()}.`,
      booking_id: saved.id,
      status: saved.status,
      start_at: saved.start_at,
      end_at: saved.end_at,
      date: dateLabel,
      time: timeLabel,
      customer_email_sent:
        emailResults[0].status === "fulfilled"
    });

  } catch (error) {
    console.error("Booking API error:", error.message);

    return res.status(500).json({
      error: "Unable to process your booking. Please try again or contact us."
    });
  }
};
