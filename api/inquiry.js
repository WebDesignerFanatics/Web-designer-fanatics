
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body || {};

    // Verify Cloudflare Turnstile security token
    const token = body["cf-turnstile-response"];
    const secret = process.env.TURNSTILE_SECRET_KEY;

    if (!secret) {
      return res.status(500).json({
        error: "Security configuration unavailable."
      });
    }

    if (
      typeof token !== "string" ||
      !token ||
      token.length > 2048
    ) {
      return res.status(400).json({
        error: "Please complete the security verification."
      });
    }

    const verification = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: secret,
          response: token
        }),
        signal: AbortSignal.timeout(8000)
      }
    );

    const verificationResult = await verification.json();

    if (
      !verification.ok ||
      !verificationResult.success ||
      ![
        "webdesignerfanatics.com",
        "www.webdesignerfanatics.com"
      ].includes(verificationResult.hostname)
    ) {
      return res.status(403).json({
        error: "Security verification failed. Please try again."
      });
    }

    // Clean and validate customer information
    const clean = (value, max) =>
      typeof value === "string"
        ? value.trim().slice(0, max)
        : "";

    const inquiry = {
      full_name: clean(body.name, 150),
      business_name: clean(body.business, 200) || "Not provided",
      email: clean(body.email, 254),
      phone: clean(body.phone, 50),
      service_type: clean(body.need, 200),
      budget: clean(body.budget, 100),
      project_details: clean(body.details, 5000)
    };

    if (
      !inquiry.full_name ||
      !inquiry.service_type ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email)
    ) {
      return res.status(400).json({
        error: "Please complete the required fields."
      });
    }

    // Prevent unsafe HTML in email templates
    const escapeHtml = (value) =>
      String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    // Connect to Supabase
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;

    if (!url || !key) {
      return res.status(500).json({
        error: "Server configuration unavailable."
      });
    }

    // Save customer inquiry
    const response = await fetch(
      `${url}/rest/v1/customer_inquiries`,
      {
        method: "POST",
        headers: {
          "apikey": key,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify(inquiry)
      }
    );

    if (!response.ok) {
      return res.status(500).json({
        error: "Unable to save inquiry."
      });
    }

    // Email configuration
    const resendKey = process.env.RESEND_API_KEY;
    const fromEmail = process.env.RESEND_FROM_EMAIL;
    const ownerEmail = process.env.INQUIRY_NOTIFICATION_EMAIL;
    const businessEmail = "contact@webdesignerfanatics.com";

    // Reusable email sending function
    async function sendEmail(payload, label) {
      try {
        const emailResponse = await fetch(
          "https://api.resend.com/emails",
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${resendKey}`,
              "Content-Type": "application/json"
            },
            signal: AbortSignal.timeout(8000),
            body: JSON.stringify(payload)
          }
        );

        if (!emailResponse.ok) {
          console.error(
            `${label} failed:`,
            emailResponse.status
          );
          return false;
        }

        console.log(`${label} accepted by Resend.`);
        return true;

      } catch (error) {
        console.error(`${label} could not be sent.`);
        return false;
      }
    }

    // Send emails only after inquiry is saved
    if (resendKey && fromEmail) {

      const sender =
        `Web Designer Fanatics <${fromEmail}>`;

      // Business owner notification
      const ownerNotification = {
        from: sender,
        to: [ownerEmail],
        reply_to: inquiry.email,
        subject: "New Website Inquiry - Web Designer Fanatics",

        text: [
          "You have received a new website inquiry!",
          "",
          `Name: ${inquiry.full_name}`,
          `Business: ${inquiry.business_name}`,
          `Email: ${inquiry.email}`,
          `Phone: ${inquiry.phone || "Not provided"}`,
          `Service: ${inquiry.service_type}`,
          `Budget: ${inquiry.budget || "Not provided"}`,
          "",
          `Project Details: ${inquiry.project_details}`,
          "",
          "Sign in to your admin dashboard to manage this inquiry."
        ].join("\n"),

        html: `
          <div style="background:#f4f7fc;padding:24px;font-family:Arial,sans-serif;color:#122344;">
            <div style="max-width:600px;margin:auto;background:#ffffff;border:1px solid #e0e7f0;border-radius:14px;overflow:hidden;">

              <div style="background:#0d182e;color:white;padding:26px;">
                <h2 style="margin:0;font-size:20px;">
                  WEB DESIGNER FANATICS
                </h2>
                <p style="margin:8px 0 0;color:#cbd5e1;">
                  New Customer Inquiry
                </p>
              </div>

              <div style="padding:28px;line-height:1.7;">
                <h2>You've received a new lead!</h2>

                <p><strong>Name:</strong> ${escapeHtml(inquiry.full_name)}</p>
                <p><strong>Business:</strong> ${escapeHtml(inquiry.business_name)}</p>
                <p><strong>Email:</strong> ${escapeHtml(inquiry.email)}</p>
                <p><strong>Phone:</strong> ${escapeHtml(inquiry.phone || "Not provided")}</p>
                <p><strong>Service:</strong> ${escapeHtml(inquiry.service_type)}</p>
                <p><strong>Budget:</strong> ${escapeHtml(inquiry.budget || "Not provided")}</p>

                <div style="background:#f4f7fc;padding:18px;border-radius:8px;">
                  <strong>Project Details</strong>
                  <p style="white-space:pre-wrap;overflow-wrap:anywhere;">${escapeHtml(inquiry.project_details || "Not provided")}</p>
                </div>

                <p>
                  Sign in to your admin dashboard to manage this inquiry.
                </p>

                <p>
                  You can also reply directly to this email to contact the customer.
                </p>
              </div>

              <div style="background:#f4f7fc;padding:18px;text-align:center;font-size:12px;color:#64748b;">
                Web Designer Fanatics | Internal Business Notification
              </div>

            </div>
          </div>
        `
      };

      // Automatic customer confirmation
      const customerConfirmation = {
        from: sender,
        to: [inquiry.email],
        reply_to: businessEmail,
        subject: "We've Received Your Inquiry | Web Designer Fanatics",

        text: [
          "Hello,",
          "",
          "Thank you for choosing Web Designer Fanatics!",
          "",
          "We have successfully received your website inquiry.",
          "Our team will review your request and contact you to discuss the next steps.",
          "",
          "Your vision. Our creativity. A website that works.",
          "",
          "If you have any questions, simply reply to this email.",
          "",
          "Web Designer Fanatics",
          businessEmail,
          "https://webdesignerfanatics.com"
        ].join("\n"),

        html: `
          <div style="background:#f4f7fc;padding:24px;font-family:Arial,sans-serif;color:#122344;">
            <div style="max-width:600px;margin:auto;background:#ffffff;border:1px solid #e0e7f0;border-radius:16px;overflow:hidden;">

              <div style="background:#0d182e;padding:32px;text-align:center;color:white;">
                <div style="background:#315cf5;color:white;width:52px;height:52px;line-height:52px;border-radius:12px;font-size:28px;font-weight:bold;margin:0 auto 18px;">
                  W
                </div>

                <h2 style="margin:0;font-size:22px;">
                  WEB DESIGNER FANATICS
                </h2>

                <p style="color:#cbd5e1;font-size:12px;letter-spacing:1px;">
                  WEBSITE DESIGN &bull; REDESIGNS &bull; BUSINESS GROWTH
                </p>
              </div>

              <div style="padding:32px;line-height:1.7;">

                <div style="background:#ecfdf5;color:#047857;padding:12px;border-radius:8px;text-align:center;font-weight:bold;">
                  Inquiry Successfully Received
                </div>

                <h1 style="font-size:25px;margin-top:26px;">
                  Thank you for reaching out!
                </h1>

                <p>
                  Thank you for your interest in Web Designer Fanatics.
                  We're excited to learn more about your business and your website goals.
                </p>

                <p>
                  Your inquiry has been successfully received.
                  Our team will review your request and contact you to discuss the next steps.
                </p>

                <div style="background:#f4f7fc;padding:22px;border-radius:10px;margin:24px 0;">

                  <h3 style="margin-top:0;">
                    What Happens Next?
                  </h3>

                  <p>
                    <strong>1. Inquiry Review</strong><br>
                    We review your website requirements.
                  </p>

                  <p>
                    <strong>2. Personal Consultation</strong><br>
                    We connect with you to discuss your goals and project needs.
                  </p>

                  <p style="margin-bottom:0;">
                    <strong>3. Project Planning</strong><br>
                    We recommend a website solution tailored to your business.
                  </p>

                </div>

                <p>
                  At Web Designer Fanatics, our goal is to build more than just a website.
                  We create digital tools designed to help your business operate and grow more efficiently.
                </p>

                <div style="text-align:center;margin:30px 0;">
                  <a href="https://webdesignerfanatics.com"
                    style="display:inline-block;background:#315cf5;color:white;padding:15px 26px;border-radius:9px;text-decoration:none;font-weight:bold;">
                    Visit Our Website
                  </a>
                </div>

                <p>
                  Have questions? Simply reply to this email.
                </p>

                <p>
                  Best regards,<br>
                  <strong>The Web Designer Fanatics Team</strong>
                </p>

              </div>

              <div style="background:#0d182e;color:#ffffff;text-align:center;padding:25px;">

                <p style="font-size:15px;font-weight:bold;">
                  Your vision. Our creativity.<br>
                  A website that works.
                </p>

                <p style="font-size:12px;color:#cbd5e1;">
                  contact@webdesignerfanatics.com
                </p>

                <p style="font-size:11px;color:#94a3b8;">
                  You received this email because an inquiry was submitted using your email address.
                </p>

              </div>

            </div>
          </div>
        `
      };

      // Send both emails independently
      const emailTasks = [];

      if (ownerEmail) {
        emailTasks.push(
          sendEmail(
            ownerNotification,
            "Business owner notification"
          )
        );
      } else {
        console.error("Owner notification email is missing.");
      }

      emailTasks.push(
        sendEmail(
          customerConfirmation,
          "Customer confirmation"
        )
      );

      await Promise.allSettled(emailTasks);

    } else {
      console.error("Email configuration unavailable.");
    }

    // Inquiry remains saved even if email delivery fails
    return res.status(201).json({
      success: true,
      message: "Your inquiry was received!"
    });

  } catch (error) {
    console.error("Inquiry processing failed.");

    return res.status(500).json({
      error: "Something went wrong."
    });
  }
};
