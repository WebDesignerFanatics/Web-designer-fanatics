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

    if (typeof token !== "string" || !token || token.length > 2048) {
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
      !["webdesignerfanatics.com", "www.webdesignerfanatics.com"].includes(verificationResult.hostname)
    ) {
      return res.status(403).json({
        error: "Security verification failed. Please try again."
      });
    }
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

    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;

    if (!url || !key) {
      return res.status(500).json({
        error: "Server configuration unavailable."
      });
    }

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
    // Send automatic inquiry notification
    try {
      const emailResponse = await fetch(
        "https://api.resend.com/emails",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${process.env.RESEND_API_KEY}`,
            "Content-Type": "application/json"
          },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            from: `Web Designer Fanatics <${process.env.RESEND_FROM_EMAIL}>`,
            to: [process.env.INQUIRY_NOTIFICATION_EMAIL],
            subject: "New Website Inquiry - Web Designer Fanatics",
            text: [
              "You have received a new website inquiry!",
              "",
              `Name: ${inquiry.full_name}`,
              `Business: ${inquiry.business_name}`,
              `Email: ${inquiry.email}`,
              `Phone: ${inquiry.phone}`,
              `Service: ${inquiry.service_type}`,
              `Budget: ${inquiry.budget}`,
              "",
              `Project Details: ${inquiry.project_details}`
            ].join("\n")
          })
        }
      );

      if (!emailResponse.ok) {
        console.error("Email notification failed:", emailResponse.status);
      }
    } catch (emailError) {
      console.error("Unable to send email notification.");
    }


    return res.status(201).json({
      success: true,
      message: "Your inquiry was received!"
    });

  } catch (error) {
    return res.status(500).json({
      error: "Something went wrong."
    });
  }
};
